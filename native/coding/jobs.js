// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The write jobs: code (changes), restore (a backup as saved), restore all (to baselines), verify (after a HU reboot).
 * Every check happens before the first request that changes anything, and its message ends "nothing was written".
 * Whether anything was written is a fact: the job's transport records every 2E sent to the module. Once one was sent,
 * a job never ends without trying to put the module back, and its message says what was written, whether the module
 * was put back (`.restored`) and from where. The head unit (0x63) runs this service: after its 11 01 nothing more is
 * sent to it, and the check finishes after the reboot (verifyPending). */
const path = require('path');
const fs = require('fs');
const mod = require('./module.js');
const svkLib = require('./svk.js');
const crypto = require('./crypto.js');
const backup = require('./backup.js');
const discovery = require('./discovery.js');
const { withField, fieldValue } = require('./fields.js');
const { writeWhole, resetModule } = require('./write.js');
const { readJson, writeJson, hex, hex2 } = require('./fsx.js');

const SELF_ADDR = 0x63;
const ERASED_ID = 'FFFFFFFF';
const BOOT_ID = '/proc/sys/kernel/random/boot_id';
const AGAIN = 'it is checked again at the next start of the service (restart the head unit)';

/* Whatever was thrown (an Error, undefined, a string), as text. */
function errMsg(e) { return e && typeof e.message === 'string' ? e.message : String(e); }
/* The job log never stops a job: a logger that throws is ignored. Everything below logs through it. */
function safeLog(log) {
    return function (line) {
        try { if (typeof log === 'function') log(line); } catch (e) { /* a broken log is not worth a half-written module */ }
    };
}
/* The job context: the safe log, and a transport that records every 2E (a write) sent, per module address. A 2E is
 * recorded before it goes out, so one that may have reached the module counts as written. */
function jobCtx(ctx) {
    const raw = ctx.t;
    const sent = {};
    const t = {
        send(a, sid, d, o) {
            if (sid === 0x2e) sent[a] = true;
            return raw.send(a, sid, d, o);
        },
        close() { if (raw && typeof raw.close === 'function') raw.close(); }
    };
    return Object.assign({}, ctx, { log: safeLog(ctx.log), t, wrote: (a) => sent[a] === true });
}
function nothing(msg) { return new Error(/nothing was written$/.test(msg) ? msg : msg + '; nothing was written'); }
function nameOf(m) { return m.name || hex2(m.addr); }
function stateFile(p, addr) { return path.join(p.state, hex2(addr) + '.json'); }
function pendingFile(p) { return path.join(p.state, 'pending_verify.json'); }
/* This boot of the head unit (ctx.bootId() in tests): a pending check knows whether the reboot came. null: unknown. */
function bootIdOf(c) {
    let v = null;
    try { v = typeof c.bootId === 'function' ? c.bootId() : fs.readFileSync(BOOT_ID, 'utf8'); } catch (e) { v = null; }
    v = typeof v === 'string' ? v.trim() : '';
    return v || null;
}
/* The two boot ids of a pending check: the stored one and this boot's. null (or a file without one) is unknown. */
function bootsOf(c, pend) {
    const was = pend && typeof pend.boot_id === 'string' && pend.boot_id ? pend.boot_id : null;
    return { was, now: bootIdOf(c) };
}
const WAITING = 'the head unit has not restarted yet; the check runs after its reboot';
/* The pending check, in the boot that wrote it: the head unit has not restarted yet, so nothing is sent. Decided from the
 * file and the boot id alone (before any transport). null: nothing pending, a reboot came, or the boot is unknown. */
function waitingForReboot(c) {
    const pend = readJson(pendingFile(c.p));
    if (!pend) return null;
    const b = bootsOf(c, pend);
    return b.was && b.now && b.was === b.now ? { ok: false, waiting: true, message: WAITING } : null;
}
/* A head-unit job or restore all would overwrite the check of the last head-unit coding, or talk to a head unit that may
 * be going down: both wait until that check has run. */
function needNoPending(p) {
    if (fs.existsSync(pendingFile(p))) throw nothing('a check of the head unit is pending (it runs after its reboot)');
}
/* A message that sends the user to a restore: a module whose state is unknown must be scanned first, or the restore is
 * refused. `st` is the state the job left. */
function scanFirst(msg, st) {
    if (!st || st.state !== 'unknown') return msg;
    return msg.replace(/restore it from /g, 'scan first, then restore it from ').replace(/retry the restore/g, 'scan first, then retry the restore');
}

function loadState(p, addr) {
    if (typeof addr !== 'number') throw nothing('no module address');
    const m = readJson(stateFile(p, addr));
    if (!m || typeof m !== 'object') throw nothing('module ' + hex2(addr) + ' is not known: scan first');
    return Object.assign({}, m, { addr });
}
function layoutsOf(db, m) {
    const list = Array.isArray(m.cafds) ? m.cafds : [];
    const layouts = list.map((c) => db.layout(c.id, c.version));
    if (!layouts.length || layouts.some((l) => !l)) throw nothing(nameOf(m) + ': no layout for a CAFD version');
    return layouts;
}
function idsOf(layouts) { return layouts.map((l) => ({ id: l.id, version: l.version })); }
function needComplete(m) {
    const s = svkLib.parseSvk(m.svk ? Buffer.from(m.svk, 'hex') : null);
    if (s && s.cafds.length > (Array.isArray(m.cafds) ? m.cafds.length : 0)) {
        throw nothing(nameOf(m) + ': the CAFD versions are unknown (a CAF_ID is erased and there is no baseline)');
    }
}
function needConfirm(m, opts) {
    if (m.critical && !(opts && opts.critical_confirmed)) throw nothing(nameOf(m) + ' is a critical module: confirm twice in the app');
}
function needWritable(m, verb) {
    if (m.state === 'unknown' || m.state === 'read_only') {
        throw nothing(nameOf(m) + ' cannot be ' + verb + ': ' + (m.reason || m.state) + (m.state === 'unknown' ? ': scan first' : ''));
    }
}
function needVin(m) {
    if (!m.vin) throw nothing(nameOf(m) + ': the module\'s VIN is not known: scan first');
}
/* The module belongs to the car that was scanned: its VIN is car.json's, when car.json names one. */
function needCarVin(p, m) {
    const car = readJson(path.join(p.state, 'car.json'));
    const vin = car && typeof car === 'object' && typeof car.vin === 'string' && car.vin.length === 17 ? car.vin : null;
    if (vin && m.vin !== vin) throw nothing(nameOf(m) + ': the module\'s VIN ' + m.vin + ' is not the car\'s (' + vin + '): scan first');
}
/* The VIN the module answers now (22 F1 90), read with the SVK before anything is saved or sent: a module swapped or
 * re-VINned since the scan is refused. An unanswered or short answer is logged and not compared. */
async function liveVin(c, addr, m) {
    const b = await mod.readDid(c.t, addr, 'F190');
    const v = b ? b.toString('latin1').replace(/[^\x20-\x7e]/g, '') : '';
    if (!b) { c.log('the VIN (22 F1 90) was not answered: not compared'); return; }
    if (v.length !== 17) { c.log('the VIN (22 F1 90) is ' + v.length + ' characters, not 17: not compared'); return; }
    c.log('the module answers VIN ' + v);
    if (v !== m.vin) throw new Error(nameOf(m) + ': the module answers VIN ' + v + ', not ' + m.vin + '; scan first');
}
/* A key part as crypto.js uses it: a hex modulus of whole 32-bit words and a hex private exponent. */
function keyPartOk(k) {
    return !!k && typeof k.modulus_hex === 'string' && /^([0-9A-Fa-f]{8})+$/.test(k.modulus_hex) &&
        typeof k.private_exponent_hex === 'string' && /^[0-9A-Fa-f]+$/.test(k.private_exponent_hex);
}
const DIGESTS = ['sha256', 'sha1', 'md5'];
/* The module's key, with the digest its signatures use (found by discovery, in the state as `digest`; null: the key's
 * own). Every signature a job checks or makes uses it. */
function needKey(db, m) {
    const key = m.btld ? db.key(m.btld) : null;
    if (!key || !key.ncd || !key.l3) throw nothing(nameOf(m) + ': no key for BTLD ' + m.btld);
    if (!keyPartOk(key.ncd) || !keyPartOk(key.l3)) {
        throw nothing(nameOf(m) + ': the key for BTLD ' + m.btld + ' is not usable (NCD and L3 need a hex modulus and private exponent)');
    }
    return { ncd: key.ncd, l3: key.l3, digest: DIGESTS.indexOf(m.digest) >= 0 ? m.digest : null };
}
function digestName(key) { return key.digest || key.ncd.digest || 'sha256'; }
/* A value is hex digits: exactly two for a field in one byte, two per byte for a byte range; kept in upper case. */
function strictChanges(changes) {
    if (!Array.isArray(changes)) throw nothing('the changes are not a list');
    return changes.map((ch) => {
        const c = ch && typeof ch === 'object' ? ch : {};
        const range = Number.isInteger(c.start) && Number.isInteger(c.end) && c.end >= c.start;
        const width = !range ? 0 : c.start === c.end ? 2 : 2 * (c.end - c.start + 1);
        if (!width || typeof c.hex !== 'string' || c.hex.length !== width || !/^[0-9A-Fa-f]+$/.test(c.hex)) {
            throw nothing('value ' + JSON.stringify(c.hex) + ' does not fit ' + c.did + ' ' + c.start + '-' + c.end + '/' + c.mask +
                (width ? ' (' + width + ' hex digits)' : ' (no byte range)'));
        }
        return { did: c.did, start: c.start, end: c.end, mask: c.mask, hex: c.hex.toUpperCase() };
    });
}
function groupOf(layouts, did) { return layouts.map((l) => l.datagroups.filter((g) => g.did === did)[0]).filter(Boolean)[0]; }
function fieldOf(layouts, w) {
    const g = groupOf(layouts, w.did);
    return g && (g.fields || []).filter((x) => x.start === w.start && x.end === w.end && x.mask === w.mask)[0];
}
/* The field exists in a USER datagroup (the others are overwritten by the signing, or not written at all) and the value
 * fits its mask: known before anything is sent. */
function fieldFor(layouts, w, name) {
    const g = groupOf(layouts, w.did);
    const f = g && g.cls === 'USER' ? fieldOf(layouts, w) : null;
    if (!f) throw nothing('no field ' + w.did + ' ' + w.start + '-' + w.end + '/' + w.mask + ' on ' + name + (g && g.cls !== 'USER' ? ' that can be coded' : ''));
    try { withField(Buffer.alloc(Math.max(groupOf(layouts, w.did).length || 0, f.end + 1)), f, w.hex); } catch (e) { throw nothing(errMsg(e)); }
    return f;
}
function changeText(w) { return w.did + ' ' + w.start + '-' + w.end + '/' + w.mask + ' = ' + w.hex; }
/* The list applied in order to a scratch copy of the pages: every change must read back as its own value. Every bit a
 * field reads is set by the changes, so blank pages tell the same as the module's. Overlapping changes that agree pass. */
function needConsistent(layouts, want, fields) {
    const len = {};
    want.forEach((w, i) => { len[w.did] = Math.max(len[w.did] || 0, groupOf(layouts, w.did).length || 0, fields[i].end + 1); });
    function apply(idx) {
        const pages = {};
        idx.forEach((i) => { pages[want[i].did] = withField(pages[want[i].did] || Buffer.alloc(len[want[i].did]), fields[i], want[i].hex); });
        return pages;
    }
    if (!badChanges(layouts, apply(want.map((w, i) => i)), want)) return;
    for (let i = 0; i < want.length; i++) {
        for (let j = i + 1; j < want.length; j++) {
            if (badChanges(layouts, apply([i, j]), [want[i], want[j]])) {
                throw nothing('changes ' + changeText(want[i]) + ' and ' + changeText(want[j]) + ' set the same bits to different values');
            }
        }
    }
    throw nothing('the changes set the same bits to different values');
}
function cpsFor(cps, vin) {
    if (cps && cps.length === 7 && !cps.every((b) => b === 0xff)) return cps;
    if (vin && vin.length === 17) return Buffer.from(vin.slice(-7), 'latin1');
    throw new Error('CPS 37FE is erased and the VIN cannot replace it');
}
function loadBackup(p, rel) { try { return backup.load(p, rel); } catch (e) { return null; } }
function sameVersions(b, layouts) {
    return !!b && Array.isArray(b.cafds) &&
        b.cafds.map((c) => c.id + '/' + c.version).join(',') === layouts.map((l) => l.id + '/' + l.version).join(',');
}
/* Why a backup cannot put a module back (null when it can): every CAFD must be complete and signed. */
function whyUnusable(b, layouts, key) {
    if (!b) return 'it cannot be read';
    let a;
    try { a = mod.analyze(layouts, backup.pagesOf(b), key.ncd, key.digest); } catch (e) { return 'its pages are incomplete'; }
    if (a.some((x) => x.cafErased)) return 'its CAF_IDs are erased';
    if (a.some((x) => !x.cafOk || !x.sigOk)) return 'its coding is not complete and signed';
    return null;
}
function planFrom(m, layouts, key, b) {
    const pages = backup.pagesOf(b);
    return { addr: m.addr, btld: m.btld, l3: key.l3, src: m.src, cps: cpsFor(b.cps ? Buffer.from(b.cps, 'hex') : null, m.vin),
        cafds: layouts.map((lay) => ({ layout: lay, pages })) };
}
function badSigs(layouts, pages, key) {
    const a = mod.analyze(layouts, pages, key && key.ncd, key && key.digest).filter((x) => !x.sigOk || !x.cafOk)[0];
    return a ? a.cafd + ': a signature or CAF_ID is wrong' : null;
}
function badChanges(layouts, pages, want) {
    for (const w of want || []) {
        const f = fieldOf(layouts, w);
        const v = f && pages[w.did] ? fieldValue(pages[w.did], f) : null;
        const hexv = String(w.hex).toUpperCase();
        if (v !== hexv) return w.did + ' ' + w.start + '-' + w.end + '/' + w.mask + ' reads ' + v + ', not ' + hexv;
    }
    return null;
}
function badPages(pages, want) {
    const d = Object.keys(want).filter((x) => !pages[x] || !pages[x].equals(want[x]))[0];
    return d ? d + ' differs from the backup' : null;
}
/* The live SVK (22 F1 01): as many CAFD entries as `list`, each erased or one of list's id/version pairs, each pair
 * used once. Returns the SVK read; throws `changed` when the module's software is not that list. */
async function liveSvk(t, addr, list, name, changed) {
    const svkBuf = await mod.readDid(t, addr, 'F101');
    const s = svkLib.parseSvk(svkBuf);
    if (!s) throw new Error(name + ': the SVK (22 F1 01) cannot be read');
    const left = list.map((x) => x.id + '/' + x.version);
    const same = s.cafds.length === left.length && s.cafds.every((e) => {
        if (e.id === ERASED_ID) return true;
        const i = left.indexOf(e.id + '/' + e.version);
        if (i >= 0) left.splice(i, 1);
        return i >= 0;
    });
    if (!same) throw new Error(name + ': ' + changed);
    return svkBuf;
}

function learn(c, addr, patch) {
    try { discovery.learn(c.p, addr, patch); } catch (e) { c.log('could not save what was learned about ' + hex2(addr) + ': ' + errMsg(e)); }
}
/* car.json's entry of the module follows its state file (state, name, critical), so Home shows what the last job left. */
function carEntry(c, st) {
    const file = path.join(c.p.state, 'car.json');
    try {
        const car = readJson(file);
        if (!car || typeof car !== 'object' || !Array.isArray(car.modules)) return;
        const k = car.modules.filter((x) => x && x.addr === st.addr)[0];
        if (!k) return;
        k.state = st.state;
        k.name = st.name === undefined ? null : st.name;
        k.critical = st.critical;
        writeJson(file, car, 0o644);
    } catch (e) {
        c.log('car.json was not updated for ' + hex2(st.addr) + ': ' + errMsg(e));
    }
}
/* Best effort: the state file says what the module is now, under the identity it had (the known VIN goes in, and stays
 * when the module did not tell it). When the module cannot be re-read, the state says unknown and why. car.json's entry
 * follows. A failure here never hides the job's own result. Returns the state written. */
async function refresh(c, m, job) {
    const st = await refreshState(c, m, job);
    if (st && typeof st.addr === 'number') carEntry(c, st);
    return st;
}
async function refreshState(c, m, job) {
    const addr = m.addr;
    let r;
    try {
        let svk = null;
        for (let i = 0; i < 3 && !svk; i++) svk = await mod.readDid(c.t, addr, 'F101');
        r = await discovery.inspect(Object.assign({}, c, { vin: c.vin || m.vin }), addr, svk);
    } catch (e) {
        c.log('the state of ' + hex2(addr) + ' was not refreshed: ' + errMsg(e));
        const u = { addr, name: m.name || null, critical: m.critical !== false, vin: m.vin || null, state: 'unknown',
            reason: 'not re-read after ' + job + ': ' + errMsg(e), updated: c.now().toISOString() };
        try { writeJson(stateFile(c.p, addr), u, 0o644); } catch (e2) { c.log('state write ' + hex2(addr) + ' failed: ' + errMsg(e2)); }
        return u;
    }
    if (r && !r.vin && m.vin) {
        r.vin = m.vin;
        try { writeJson(stateFile(c.p, addr), r, 0o644); } catch (e) { c.log('state write ' + hex2(addr) + ' failed: ' + errMsg(e)); }
    }
    return r;
}
async function afterRefused(c, m, e, job) {
    learn(c, m.addr, { refused: { reason: errMsg(e), at: c.now().toISOString() } });
    try { await c.t.send(m.addr, 0x10, [0x01], { src: m.src }); } catch (e2) { c.log('10 01 failed: ' + errMsg(e2)); }
    await refresh(c, m, job);
}
/* Puts the module back after a failure once a 2E was sent. The pre-write backup is the source; when it cannot put the
 * module back (the module was already incomplete), `useBaseline` allows the baseline of the same VIN and CAFD versions,
 * complete and signed; otherwise the module is reported left incomplete. */
async function putBack(c, m, layouts, key, pre, err, useBaseline) {
    let src = pre, b = loadBackup(c.p, pre), note = ' (as it was before)';
    const why = whyUnusable(b, layouts, key);
    if (why && !useBaseline) {
        err.restored = false;
        err.message += '; the module is left incomplete (the pre-write backup ' + pre + ' cannot put it back: ' + why + '): retry the restore';
        return err;
    }
    if (why) {
        let base = null, bb = null, lookup = null;
        try {
            base = m.vin ? backup.baselineOf(c.p, m.vin, m.addr) : null;
            bb = base ? loadBackup(c.p, base) : null;
        } catch (e) {
            lookup = errMsg(e);
        }
        if (!bb || bb.vin !== m.vin || !sameVersions(bb, layouts) || whyUnusable(bb, layouts, key)) {
            err.restored = false;
            err.message += '; no valid backup exists to put it back (the pre-write backup ' + pre + ' cannot: ' + why + '; ' +
                (lookup ? 'the baseline cannot be looked up: ' + lookup : 'there is no complete baseline of the same CAFD versions') +
                '): the module is left incomplete';
            return err;
        }
        src = base; b = bb; note = ' (its baseline: the pre-write backup cannot put it back, ' + why + ')';
    }
    c.log('putting ' + nameOf(m) + ' back from ' + src);
    try {
        await writeWhole(c.t, planFrom(m, layouts, key, b), c.log);
        err.restored = true;
        err.message += '; the module was restored from ' + src + note;
    } catch (e2) {
        err.restored = false;
        err.message += '; putting it back from ' + src + ' failed too (' + errMsg(e2) + '): the module may be left incomplete, restore it from ' +
            src + ' in Backups';
    }
    return err;
}
/* writeWhole failed. With no 2E sent nothing was written (a refused session or seed is learned); once one was sent,
 * the module goes back from the pre-write backup. Returns the error to throw. */
async function failedWrite(c, m, e, job, what, pre, layouts, key, useBaseline) {
    const name = nameOf(m);
    if (!c.wrote(m.addr)) {
        if (e && e.code === 'REFUSED') {
            await afterRefused(c, m, e, job);
            return nothing(name + ' refused coding (' + errMsg(e) + ')');
        }
        await refresh(c, m, job);
        return nothing(name + ': ' + errMsg(e));
    }
    c.log('failed after writing started: ' + errMsg(e));
    const err = await putBack(c, m, layouts, key, pre, new Error(name + ': ' + what + ' (' + errMsg(e) + ')'), useBaseline);
    err.message = scanFirst(err.message, await refresh(c, m, job));
    return err;
}
/* Any module but the head unit: the 11 01 applies the coding; resetModule waits until the module answers again. */
function restartModule(c, m) { return resetModule(c.t, m.addr, Object.assign({ src: m.src }, c.resetOpts || {}), c.log); }
/* The head unit runs this service, and its 11 01 reboots it: the check is saved first and finishes after the reboot
 * (verifyPending). The job sends 10 03 and 11 01, then nothing more to the head unit, and returns at once. */
async function restartSelf(c, m, spec, what) {
    const name = nameOf(m), file = pendingFile(c.p);
    try {
        writeJson(file, { addr: m.addr, at: c.now().toISOString(), boot_id: bootIdOf(c), verify: spec }, 0o644);
    } catch (e) {
        await refresh(c, m, spec.kind);   /* no 11 01 was sent: the head unit can still be read */
        throw new Error(name + ': ' + what + '; only the restart failed (the check after the reboot could not be saved (' +
            errMsg(e) + '), so the head unit was not restarted)');
    }
    c.log('head unit: restarting now; the check finishes after the reboot');
    let failed = null;
    try {
        await c.t.send(m.addr, 0x10, [0x03], { src: m.src });
        const u = await c.t.send(m.addr, 0x11, [0x01], { src: m.src });
        c.log('<- 11 01: ' + (u ? hex(u) : '(none)'));
        if (u && u[0] === 0x7f) failed = 'ECUReset refused (' + hex(u) + ')';
    } catch (e) {
        failed = errMsg(e);
    }
    if (failed) {
        let left = '';
        try { fs.unlinkSync(file); } catch (e) { left = '; ' + file + ' could not be removed (' + errMsg(e) + '): its check is not after a reboot'; }
        throw new Error(name + ': ' + what + ', but the head unit did not restart (' + failed + '): it takes effect at the head unit\'s next restart' + left);
    }
    return { ok: true, pending: true, message: name + ': restarting the head unit; the check finishes after the reboot' };
}
/* After a put-back: the module is restarted, then read back; only signatures and CAF_IDs that check make it "restored and
 * restarted". Returns what to add to the message. */
async function restartRestored(c, m, layouts, key) {
    try {
        await restartModule(c, m);
    } catch (e) {
        return '; restored; restart failed: ' + errMsg(e) + ', it takes effect at the next restart';
    }
    let back;
    try {
        back = await mod.readPages(c.t, m.addr, layouts);
    } catch (e) {
        return '; restored and restarted, but reading it back failed (' + errMsg(e) + ')';
    }
    const bad = badSigs(layouts, back, key);
    return bad ? '; restored and restarted, but the check after that restart failed (' + bad + ')' : '; restored and restarted';
}
async function confirmed(c, m, job, message) {
    learn(c, m.addr, { refused: null, confirmed: c.now().toISOString() });
    const module = await refresh(c, m, job);
    return { ok: true, message, module };
}

async function code(ctx, addr, changes, opts) {
    const c = jobCtx(ctx);
    const { t, db, p, log } = c;
    if (addr === SELF_ADDR) needNoPending(p);
    const m = loadState(p, addr);
    const name = nameOf(m);
    needComplete(m);
    needConfirm(m, opts);
    needWritable(m, 'coded');
    needVin(m);
    needCarVin(p, m);
    const want = strictChanges(changes);
    if (!want.length && m.state !== 'invalid') throw nothing(name + ': nothing to change');
    const key = needKey(db, m);
    const layouts = layoutsOf(db, m);
    const fields = want.map((w) => fieldFor(layouts, w, name));
    needConsistent(layouts, want, fields);
    let pre, plan;
    try {
        log('reading the SVK of ' + name);
        const svkBuf = await liveSvk(t, addr, idsOf(layouts), name, 'the module\'s software changed since the last scan: scan first');
        await liveVin(c, addr, m);
        log('reading ' + name);
        const pages = await mod.readPages(t, addr, layouts);
        const cpsLive = await mod.readDid(t, addr, '37FE');
        pre = backup.save(p, backup.make({ vin: m.vin, addr, name: m.name, btld: m.btld, svkHex: svkBuf.toString('hex') }, layouts, pages, cpsLive, 'pre-write', c.now()), c.now());
        log('backup ' + pre);
        log('signing with digest ' + digestName(key));
        mod.analyze(layouts, pages, key.ncd, key.digest).forEach((a) => {
            if (!a.cafOk && !a.cafErased) throw new Error(a.cafd + ': live CAF_ID is neither ' + a.cafd + ' nor erased');
            if (!a.sigOk && !a.cafErased && !a.sigErased) throw new Error(a.cafd + ': live signature does not verify with the database key');
        });
        const cps = cpsFor(cpsLive, m.vin);
        const next = {};
        Object.keys(pages).forEach((d) => { next[d] = Buffer.from(pages[d]); });
        want.forEach((w, i) => { next[w.did] = withField(next[w.did], fields[i], w.hex); });
        const cafds = layouts.map((lay) => {
            const s = mod.sysOf(lay);
            next[s.caf.did] = svkLib.cafIdFor(lay.id, lay.version);
            const content = mod.signedContent(lay, next);
            const sig = crypto.signCafd(content, key.ncd, key.digest);
            if (!crypto.verifyCafd(content, sig, key.ncd, key.digest)) throw new Error(lay.cafd + ': signature self-check failed');
            next[s.sig.did] = sig;
            return { layout: lay, pages: next };
        });
        plan = { addr, btld: m.btld, l3: key.l3, src: m.src, cps, cafds };
    } catch (e) {
        throw nothing(errMsg(e));
    }
    log('signed ' + plan.cafds.length + ' CAFD(s); writing ' + name);
    try {
        await writeWhole(t, plan, log);
    } catch (e) {
        throw await failedWrite(c, m, e, 'code', 'coding failed', pre, layouts, key, true);
    }
    log('written and accepted by the module\'s check (31 01 0F 01)');
    learn(c, addr, { refused: null });
    const what = 'the coding was written and accepted by the module\'s check (31 01 0F 01)';
    if (addr === SELF_ADDR) return restartSelf(c, m, { kind: 'code', changes: want, pre, cafds: idsOf(layouts) }, what);
    try {
        await restartModule(c, m);
    } catch (e) {
        await refresh(c, m, 'code');
        throw new Error(name + ': ' + what + '; only the restart failed (' + errMsg(e) + ')');
    }
    let after;
    try {
        after = await mod.readPages(t, addr, layouts);
    } catch (e) {
        await refresh(c, m, 'code');
        throw new Error(name + ': the coding was written, accepted by the module\'s check (31 01 0F 01) and the module restarted, ' +
            'but reading it back failed (' + errMsg(e) + ')');
    }
    const bad = badSigs(layouts, after, key) || badChanges(layouts, after, want);
    if (bad) {
        log('the check after the restart failed: ' + bad);
        const err = await putBack(c, m, layouts, key, pre, new Error(name + ': the check after the restart failed (' + bad + ')'), true);
        if (err.restored) err.message += await restartRestored(c, m, layouts, key);
        err.message = scanFirst(err.message, await refresh(c, m, 'code'));
        throw err;
    }
    return confirmed(c, m, 'code', 'coded and verified');
}

async function restore(ctx, addr, rel, opts) {
    const c = jobCtx(ctx);
    const { t, db, p, log } = c;
    if (addr === SELF_ADDR) needNoPending(p);
    const m = loadState(p, addr);
    const name = nameOf(m);
    needComplete(m);
    needConfirm(m, opts);
    needWritable(m, 'restored');
    const key = needKey(db, m);
    let b;
    try { b = backup.load(p, rel); } catch (e) { throw nothing(errMsg(e)); }
    if (b.addr !== addr) throw nothing('backup ' + rel + ' is not for ' + hex2(addr));
    needVin(m);
    if (b.vin !== m.vin) throw nothing(name + ': the backup is from another car');
    const saved = (Array.isArray(b.cafds) ? b.cafds : []).map((x) => x.id + '/' + x.version);
    const known = (Array.isArray(m.cafds) ? m.cafds : []).map((x) => x.id + '/' + x.version);
    if (known.join(',') !== saved.join(',')) throw nothing(name + ': the module\'s software changed since this backup (' + saved.join(',') + ' -> ' + known.join(',') + ')');
    const layouts = layoutsOf(db, m);
    log('checking signatures with digest ' + digestName(key));
    if (whyUnusable(b, layouts, key)) throw nothing(name + ': the backup ' + rel + ' is not complete and signed');
    let pre, plan;
    try {
        log('reading the SVK of ' + name);
        const svkBuf = await liveSvk(t, addr, b.cafds, name, 'the module\'s software changed since this backup');
        await liveVin(c, addr, m);
        log('reading ' + name);
        const pages = await mod.readPages(t, addr, layouts);
        const cpsLive = await mod.readDid(t, addr, '37FE');
        pre = backup.save(p, backup.make({ vin: m.vin, addr, name: m.name, btld: m.btld, svkHex: svkBuf.toString('hex') }, layouts, pages, cpsLive, 'pre-write', c.now()),
            c.now(), { keep: rel });
        log('backup ' + pre);
        plan = planFrom(m, layouts, key, b);
    } catch (e) {
        throw nothing(errMsg(e));
    }
    log('restoring ' + rel);
    try {
        await writeWhole(t, plan, log);
    } catch (e) {
        throw await failedWrite(c, m, e, 'restore', 'restoring ' + rel + ' failed', pre, layouts, key, false);
    }
    log('written and accepted by the module\'s check (31 01 0F 01)');
    learn(c, addr, { refused: null });
    const what = 'the backup ' + rel + ' was written and accepted by the module\'s check (31 01 0F 01)';
    if (addr === SELF_ADDR) return restartSelf(c, m, { kind: 'restore', file: rel, pre, cafds: idsOf(layouts) }, what);
    try {
        await restartModule(c, m);
    } catch (e) {
        await refresh(c, m, 'restore');
        throw new Error(name + ': ' + what + '; only the restart failed (' + errMsg(e) + ')');
    }
    let after;
    try {
        after = await mod.readPages(t, addr, layouts);
    } catch (e) {
        await refresh(c, m, 'restore');
        throw new Error(name + ': the backup ' + rel + ' was written, accepted by the module\'s check (31 01 0F 01) and the module restarted, ' +
            'but reading it back failed (' + errMsg(e) + ')');
    }
    const bad = badPages(after, plan.cafds[0].pages);
    if (bad) {
        await refresh(c, m, 'restore');
        throw new Error(name + ' does not match the backup after the restart (' + bad + ')');
    }
    return confirmed(c, m, 'restore', 'restored and verified');
}

/* Every module whose pages differ from its baseline, the head unit last (its restart reboots this service). Without
 * the confirmation, critical modules are neither read nor written. The head unit is restored only when every module
 * before it went well, and the job returns as soon as its 11 01 is sent. */
async function restoreAll(ctx, opts) {
    const c = jobCtx(ctx);
    needNoPending(c.p);
    const stopping = () => { try { return typeof ctx.stopping === 'function' && !!ctx.stopping(); } catch (e) { return false; } };
    const critOk = !!(opts && opts.critical_confirmed);
    const car0 = readJson(path.join(c.p.state, 'car.json'), { modules: [] });
    const car = car0 && typeof car0 === 'object' ? car0 : { modules: [] };
    const all = Array.isArray(car.modules) ? car.modules : [];
    const isSelf = (k) => !!k && k.addr === SELF_ADDR;
    const order = all.filter((k) => !isSelf(k)).concat(all.filter(isSelf));
    const results = [];
    const todo = [];
    for (const k of order) {   /* before any request */
        const addr = k && typeof k.addr === 'number' ? k.addr : null;
        try {
            if (addr === null) throw new Error('car.json lists a module without an address');
            const m = readJson(stateFile(c.p, addr));
            if ((m ? m.state : k.state) === 'read_only') {   /* never written: nothing to confirm, nothing to read */
                results.push({ addr, ok: true, message: 'read only: skipped' });
            } else if (!critOk && ((m && m.critical) || k.critical)) {
                results.push({ addr, ok: false, message: 'critical module: needs the confirmation; nothing was written' });
            } else {
                todo.push(addr);
            }
        } catch (e) {
            results.push({ addr, ok: false, message: errMsg(e) });
        }
    }
    for (const addr of todo) {
        if (stopping()) {   /* between modules: the module in progress was finished, the rest waits; never the head unit */
            results.push({ addr, ok: false, message: 'not restored: the service was stopping' });
            continue;
        }
        try {
            const m = readJson(stateFile(c.p, addr));
            const k = all.filter((x) => x && x.addr === addr)[0] || {};
            const vin = (m && m.vin) || car.vin;
            const base = vin ? backup.baselineOf(c.p, vin, addr) : null;
            if (!base) {
                results.push((m ? m.state : k.state) === 'invalid'
                    ? { addr, ok: false, message: 'invalid and no baseline to restore' }
                    : { addr, ok: true, message: 'no baseline: skipped' });
                continue;
            }
            const b = backup.load(c.p, base);
            const layouts = (Array.isArray(b.cafds) ? b.cafds : []).map((x) => c.db.layout(x.id, x.version));
            if (!layouts.length || layouts.some((l) => !l)) throw new Error('no layout for a CAFD version of the baseline ' + base);
            const now = await mod.readPages(c.t, addr, layouts);
            if (!badPages(now, backup.pagesOf(b))) continue;
            if (addr === SELF_ADDR) {
                const failed = results.filter((r) => !r.ok).length;
                if (failed) {
                    results.push({ addr, ok: false, message: 'not restored: ' + failed + ' module(s) failed first; restore the head unit on its own' });
                    continue;
                }
                const r = await restore(ctx, addr, base, opts);
                if (r && r.pending) {   /* its 11 01 is sent: nothing more */
                    results.push({ addr, ok: true, pending: true, message: 'restarting; the check finishes after the reboot' });
                    break;
                }
                results.push({ addr, ok: true, message: 'restored to baseline' });
                continue;
            }
            await restore(ctx, addr, base, opts);
            results.push({ addr, ok: true, message: 'restored to baseline' });
        } catch (e) {
            results.push({ addr, ok: false, message: errMsg(e) });
            if (addr === SELF_ADDR) break;
        }
    }
    const out = { ok: results.every((r) => r.ok), results };
    if (results.some((r) => r.pending)) out.pending = true;
    return out;
}

/* After a head unit reboot: the check saved before the restart (code or restore spec). In the boot that wrote it (the
 * head unit has not restarted yet) nothing is sent and the file stays. The file goes once the check ran. The head unit
 * is put back once from the spec's pre-write backup, without a restart and without a new pending file, after a code
 * spec that fails, or when its signatures or CAF_IDs are wrong; a restore whose pages merely differ is reported, as for
 * any other module. Only a read failure is worth another try (`.retry`). */
async function verifyPending(ctx) {
    const c = jobCtx(ctx);
    const file = pendingFile(c.p);
    const pend = readJson(file);
    if (!pend) return null;
    const boots = bootsOf(c, pend);
    if (boots.was && boots.now && boots.was === boots.now) return { ok: false, waiting: true, message: WAITING };
    const spec = pend.verify && typeof pend.verify === 'object' ? pend.verify : {};
    /* A check that cannot run will not run on a later try either. After a known reboot it is dropped, so head-unit jobs
     * are no longer held up; in a boot that cannot be told, the file stays for the next start. */
    const cannot = (who, why, plain) => {
        if (!(boots.was && boots.now)) return new Error(who + ': the check after the reboot cannot run: ' + why + '; ' + AGAIN);
        try { fs.unlinkSync(file); } catch (e) { c.log('could not remove ' + file + ': ' + errMsg(e)); }
        return new Error('the check after the reboot could not run: ' + (plain || who + ': ' + why) + '; the head unit was not checked');
    };
    if (typeof pend.addr !== 'number') throw cannot('pending_verify.json', 'it names no module', 'pending_verify.json names no module');
    const st = readJson(stateFile(c.p, pend.addr));
    if (!st || typeof st !== 'object') throw cannot(hex2(pend.addr), 'the module is not known', 'the module ' + hex2(pend.addr) + ' is not known');
    const m = Object.assign({}, st, { addr: pend.addr });
    const name = nameOf(m);
    const list = Array.isArray(spec.cafds) && spec.cafds.length ? spec.cafds : (Array.isArray(m.cafds) ? m.cafds : []);
    const layouts = list.map((x) => (x && x.id && x.version ? c.db.layout(x.id, x.version) : null));
    if (!layouts.length || layouts.some((l) => !l)) throw cannot(name, 'no layout for a CAFD version');
    let key = null;
    try { key = needKey(c.db, m); } catch (e) { key = null; }
    if (!key && spec.kind !== 'restore') throw cannot(name, 'no usable key for BTLD ' + m.btld);
    let after;
    try {
        after = await mod.readPages(c.t, pend.addr, layouts);
    } catch (e) {
        const e2 = new Error(name + ': the check after the reboot could not read the module (' + errMsg(e) + '); ' + AGAIN);
        e2.retry = true;
        throw e2;
    }
    const sigBad = key ? badSigs(layouts, after, key) : null;
    let bad = sigBad, compared = true;
    if (!bad && spec.kind === 'restore') {
        const b = loadBackup(c.p, spec.file);
        let want = null;
        try { want = b ? backup.pagesOf(b) : null; } catch (e) { want = null; }
        if (want) bad = badPages(after, want);
        else { compared = false; bad = 'the backup ' + spec.file + ' to compare with is gone'; }
    } else if (!bad && spec.kind === 'code') {
        bad = badChanges(layouts, after, spec.changes);
    }
    try { fs.unlinkSync(file); } catch (e) { c.log('could not remove ' + file + ': ' + errMsg(e)); }
    if (!bad) {
        learn(c, pend.addr, { refused: null, confirmed: c.now().toISOString() });
        await refresh(c, m, 'verify');
        return { ok: true, message: 'verified after the reboot' };
    }
    const out = { ok: false, message: name + ': after the reboot ' + bad };
    const putBackWanted = !!spec.pre && (spec.kind === 'code' || !!sigBad);
    if (spec.pre && !compared && !putBackWanted) {
        out.message += '; nothing was put back: if the head unit is not as wanted, restore it from ' + spec.pre + ' in Backups';
    } else if (putBackWanted && !key) {
        out.restored = false;
        out.message += '; it cannot be put back (no usable key for BTLD ' + m.btld + '): restore it from ' + spec.pre + ' in Backups';
    } else if (putBackWanted) {
        let live = null;
        try {
            await liveSvk(c.t, pend.addr, idsOf(layouts), name, 'the module\'s software changed since the check was saved');
            live = true;
        } catch (e) {
            out.restored = false;
            out.message += '; it was not put back (' + errMsg(e) + ')';
        }
        if (live) {
            c.log('the check after the reboot failed: ' + bad + '; putting ' + name + ' back from ' + spec.pre);
            const err = await putBack(c, m, layouts, key, spec.pre, new Error(out.message), true);
            out.restored = err.restored === true;
            out.message = err.message + (err.restored ? ', which takes effect at the head unit\'s next restart' : '');
        }
    }
    out.message = scanFirst(out.message, await refresh(c, m, 'verify'));
    return out;
}

module.exports = { code, restore, restoreAll, verifyPending, waitingForReboot, SELF_ADDR };
