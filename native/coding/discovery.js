// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* Discovery: reads only (22 F1 01, 22 F1 90, 22 37 FE, every datagroup). Never a session change, seed or write. */
const path = require('path');
const mod = require('./module.js');
const svkLib = require('./svk.js');
const backup = require('./backup.js');
const view = require('./view.js');
const { isCritical } = require('./policy.js');
const { writeJson, readJson, hex2 } = require('./fsx.js');

/* The modules present. The tunnel to the car's modules takes one request at a time and, for an address nobody
 * answers, stays busy about 3.3 s (see transport.js): a sweep of every address would take minutes, and one that does
 * not wait loses the modules asked while the tunnel is busy (2 to 4 of 32 found on the car on 2026-12-13, with 300 ms
 * per address). So one functional request (22 F1 50 to 0xDF) finds them: every module present answers within about
 * a second. Each, then the addresses in o.known that did not answer it (earlier scans, the database), is read
 * physically (22 F1 01, its SVK). Without any functional answer, every address from..to is asked in turn. */
async function scan(t, o) {
    o = o || {};
    const from = o.from === undefined ? 0x01 : o.from, to = o.to === undefined ? 0xef : o.to;
    const inRange = (a) => a >= from && a <= to;
    const heard = t.broadcast ? (await t.broadcast(0x22, [0xf1, 0x50], { windowMs: o.windowMs })).map((x) => x.addr).filter(inRange) : [];
    let list;
    if (heard.length) {
        list = heard.concat((o.known || []).filter((a) => inRange(a) && heard.indexOf(a) < 0));
        list = list.filter((a, i) => list.indexOf(a) === i).sort((a, b) => a - b);
    } else {
        list = [];
        for (let a = from; a <= to; a++) list.push(a);
    }
    const found = [];
    for (const a of list) {
        const u = await t.send(a, 0x22, [0xf1, 0x01], { timeoutMs: o.timeoutMs });
        if (o.onProgress) o.onProgress(a, from, to);
        if (u) found.push({ addr: a, svk: u[0] === 0x62 ? Buffer.from(u.slice(3)) : null });
        else if (heard.indexOf(a) >= 0) found.push({ addr: a, svk: null });   /* present: inspect asks again */
    }
    return found;
}

/* The car's VIN, from the first module that gives one, the BDC first: a module that answers F190 with nothing
 * (the ACSM does) then still gets its baseline, whatever its address. */
async function carVin(t, addrs) {
    const order = addrs.indexOf(0x40) >= 0 ? [0x40].concat(addrs.filter((a) => a !== 0x40)) : addrs;
    for (const a of order) {
        const b = await mod.readDid(t, a, 'F190');
        const v = b ? b.toString('latin1').replace(/[^\x20-\x7e]/g, '') : '';
        if (v.length === 17) return v;
    }
    return null;
}

/* The digests a module's signatures may use: the database key says which (the exporter's md5 is only a default), so
 * the others are tried too, the key's own first. */
const DIGESTS = ['sha256', 'sha1', 'md5'];
function digestsOf(ncd) {
    const own = DIGESTS.indexOf(ncd.digest) >= 0 ? ncd.digest : 'sha256';
    return [own].concat(DIGESTS.filter((d) => d !== own));
}
/* An NCD key discovery can check a signature with: a hex modulus of whole 32-bit words. */
function ncdUsable(ncd) { return !!ncd && typeof ncd.modulus_hex === 'string' && /^([0-9A-Fa-f]{8})+$/.test(ncd.modulus_hex); }
/* The digest with which every CAFD's signature verifies with the key, or null. */
function digestOf(layouts, pages, ncd) {
    if (!ncdUsable(ncd)) return null;
    for (const d of digestsOf(ncd)) {
        let a;
        try { a = mod.analyze(layouts, pages, ncd, d); } catch (e) { a = null; }
        if (a && a.every((x) => x.sigOk)) return d;
    }
    return null;
}
/* Why a readable module cannot be written although its CAF_IDs are intact (null: it can). */
function whyReadOnly(m, key, layouts, pages) {
    if (!key) return 'no key for BTLD ' + m.btld;
    if (!key.ncd) return 'no NCD key for BTLD ' + m.btld;
    if (!ncdUsable(key.ncd)) return 'the NCD key for BTLD ' + m.btld + ' is not usable';
    const need = 4 + key.ncd.modulus_hex.length / 2;
    const small = layouts.map((l) => pages[mod.sysOf(l).sig.did].length).filter((n) => n < need)[0];
    if (small !== undefined) return 'a SIGNATURE of ' + small + ' bytes, which the database key (' + need + ' bytes) does not fit';
    if (!m.digest) return 'the database key does not reproduce its signature';
    if (!key.l3) return 'no L3 key for BTLD ' + m.btld;
    return null;
}

function learnFile(p, addr) { return path.join(p.state, hex2(addr) + '.learn.json'); }
function learn(p, addr, patch) {
    const cur = readJson(learnFile(p, addr), { refused: null, confirmed: null });
    Object.keys(patch).forEach((k) => { cur[k] = patch[k]; });
    writeJson(learnFile(p, addr), cur, 0o644);
    return cur;
}

async function inspect(ctx, addr, svkBuf) {
    const { t, db, p } = ctx;
    if (!svkBuf) svkBuf = await mod.readDid(t, addr, 'F101');
    const svk = svkLib.parseSvk(svkBuf);
    const vinBuf = await mod.readDid(t, addr, 'F190');
    const read = vinBuf ? vinBuf.toString('latin1').replace(/[^\x20-\x7e]/g, '') : '';
    const vin = read.length === 17 ? read : (ctx.vin || null);   /* an empty or odd answer is no VIN: the known one stays */
    const ids = svk ? svk.cafds.map((c) => c.id) : [];
    const name = db.moduleName(addr, ids);
    const m = { addr, name, critical: isCritical(name), btld: svk ? svk.btld : null, svk: svkBuf ? svkBuf.toString('hex') : null,
        vin, cafds: [], state: 'unknown', reason: null, analysis: null, cps: null, view: null, updated: ctx.now().toISOString() };
    let cafds = svk ? svk.cafds.filter((c) => c.id !== 'FFFFFFFF') : [];
    const erased = !!svk && svk.cafds.some((c) => c.id === 'FFFFFFFF');
    let recovered = false, baseline = null;
    if (erased && vin) {
        const base = backup.baselineOf(p, vin, addr);
        if (base) { baseline = backup.load(p, base); cafds = baseline.cafds.map((c) => ({ id: c.id, version: c.version })); recovered = true; }
    }
    const layouts = cafds.map((c) => db.layout(c.id, c.version));
    m.cafds = cafds.map((c, i) => ({ cafd: layouts[i] ? layouts[i].cafd : 'cafd_' + c.id.toLowerCase() + '.caf.' + c.version, id: c.id, version: c.version }));
    if (erased && !recovered) {   /* any erased CAF_ID without a baseline: the CAFD list is incomplete, do not read on, never baseline */
        m.state = 'invalid';
        m.reason = 'a CAF_ID is erased (coding left incomplete) and there is no baseline to recover the CAFD versions from';
        writeJson(path.join(p.state, hex2(addr) + '.json'), m, 0o644);
        return m;
    }
    if (!svk || !cafds.length || layouts.some((l) => !l) || !layouts.every(mod.hasSys)) {
        m.reason = !svk ? 'no SVK' : !cafds.length ? 'no coding data' : layouts.some((l) => !l) ? 'a CAFD version is not in the database'
            : 'a CAFD without CAF_ID or SIGNATURE (not supported)';
        writeJson(path.join(p.state, hex2(addr) + '.json'), m, 0o644);
        return m;
    }
    const pages = await mod.readPages(t, addr, layouts);
    const cps = await mod.readDid(t, addr, '37FE');
    m.cps = cps ? cps.toString('hex') : null;
    const key = db.key(m.btld);
    const ncd = key && ncdUsable(key.ncd) ? key.ncd : null;
    m.analysis = mod.analyze(layouts, pages, ncd);
    /* Erased: a CAF_ID, or a SIGNATURE of all 00 or all FF. The first 2E erases every CAFD's, and the module rewrites
     * them CAFD by CAFD, so a write stopped after a CAF_ID and before its SIGNATURE leaves an erased SIGNATURE only. */
    const gone = m.analysis.some((a) => a.cafErased) ? 'CAF_ID' : m.analysis.some((a) => a.sigErased) ? 'SIGNATURE' : null;
    m.digest = null;
    if (!gone) {
        m.digest = digestOf(layouts, pages, ncd);
        if (m.digest) m.analysis = mod.analyze(layouts, pages, ncd, m.digest);
    } else {   /* the module's own signatures are gone: its baseline, complete and signed, tells the digest */
        try {
            if (!baseline && vin) {
                const base = backup.baselineOf(p, vin, addr);
                baseline = base ? backup.load(p, base) : null;
            }
            m.digest = baseline ? digestOf(layouts, backup.pagesOf(baseline), ncd) : null;
        } catch (e) { m.digest = null; }
    }
    m.view = view.build(m, layouts, pages, db.catalog());
    const learned = readJson(learnFile(p, addr), { refused: null, confirmed: null });
    const readOnly = gone ? null : whyReadOnly(m, key, layouts, pages);
    if (gone) {   /* Invalid means only this: a CAF_ID or a SIGNATURE is erased */
        m.state = 'invalid';
        m.reason = gone + ' erased (coding left incomplete)';
    } else if (readOnly) {
        m.state = 'read_only';
        m.reason = readOnly;
    } else if (learned.refused) {
        m.state = 'refused';
        m.reason = learned.refused.reason;
    } else {
        m.state = learned.confirmed ? 'confirmed' : 'ready';
    }
    if (vin && m.state !== 'invalid' && !backup.baselineOf(p, vin, addr)) {   /* never a baseline of erased coding */
        backup.save(p, backup.make({ vin, addr, name, btld: m.btld, svkHex: m.svk }, layouts, pages, cps, 'baseline', ctx.now()), ctx.now());
    }
    writeJson(path.join(p.state, hex2(addr) + '.json'), m, 0o644);
    return m;
}

async function discover(ctx, o) {
    o = o || {};
    const { p } = ctx;
    let found;
    const known = readJson(path.join(p.state, 'car.json'), { modules: [] }).modules.map((k) => k.addr);
    if (o.full) {
        const fromDb = ctx.db && ctx.db.addresses ? ctx.db.addresses() : [];
        found = await scan(ctx.t, { from: o.from, to: o.to, timeoutMs: o.timeoutMs, windowMs: o.windowMs, onProgress: o.onProgress,
            known: known.concat(fromDb) });
    } else {
        found = known.map((a) => ({ addr: a, svk: null }));
    }
    if (!ctx.vin && found.length) {
        const v = await carVin(ctx.t, found.map((f) => f.addr));
        if (v) ctx.vin = v;
    }
    const modules = [];
    for (const f of found) {
        try {
            const m = await inspect(ctx, f.addr, f.svk);
            if (!ctx.vin && m.vin && m.vin.length === 17) ctx.vin = m.vin;
            modules.push(m);
        } catch (e) {
            ctx.log('inspect ' + hex2(f.addr) + ' failed: ' + e.message);
            const failed = { addr: f.addr, name: null, critical: true, state: 'unknown', reason: e.message, updated: ctx.now().toISOString() };
            try { writeJson(path.join(p.state, hex2(f.addr) + '.json'), failed, 0o644); } catch (e2) { ctx.log('state write ' + hex2(f.addr) + ' failed: ' + e2.message); }
            modules.push(failed);
        }
    }
    const vin = ctx.vin || (modules.filter((m) => m.vin)[0] || {}).vin || null;
    writeJson(path.join(p.state, 'car.json'), { vin, scanned_utc: ctx.now().toISOString(),
        modules: modules.map((m) => ({ addr: m.addr, name: m.name, state: m.state, critical: m.critical })) }, 0o644);
    return { vin, modules };
}
module.exports = { scan, inspect, discover, learn };
