// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { test, done, eq, ok } = require('./t.js');
const { makeDb, LAYOUTS } = require('./fixture_db.js');
const { createCar, contentOf, sysOf, ERASED } = require('./fake_car.js');
const { createTransport } = require('../transport.js');
const { paths } = require('../paths.js');
const { openDb } = require('../db.js');
const crypto = require('../crypto.js');
const svkLib = require('../svk.js');
const discovery = require('../discovery.js');
const backup = require('../backup.js');
const jobs = require('../jobs.js');
const { key } = require('./fixed_keys.js');

async function setup(carOpts) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-root-'));
    const p = paths({ CODING_ROOT: root, CODING_RUN: path.join(root, 'run'), CODING_LOCK: path.join(root, 'lock') });
    const fx = makeDb(p.db);
    const mods = fx.car(carOpts);
    const car = createCar(mods);
    const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0, replyMs: 40 });
    let s = 0, boot = 1;
    /* B1: the boot id is injected; reboot() stands for a head-unit reboot between a job and its check */
    const ctx = { t, db: openDb(p.db), p, log: () => {}, now: () => new Date(Date.UTC(2026, 11, 12, 12, 0, s++)), resetOpts: { pollMs: 1, waitMs: 3000 },
        bootId: () => 'boot-' + boot };
    await discovery.discover(ctx, { full: true, from: 0x3f, to: 0x64, timeoutMs: 20 });
    car.log.length = 0;
    return { p, fx, mods, car, ctx, reboot: () => { boot++; } };
}
const OFF = [{ did: '3510', start: 11, end: 11, mask: 0x20, hex: '00' }];
const HU_ON = [{ did: '3000', start: 0, end: 0, mask: 4, hex: '01' }];
const VIN = 'WBATESTVIN0TEST01';
/* A head unit that accepts coding. It keeps answering after its 11 01 (the job must not talk to it any more), so a
 * verifyPending right after the job sees it as after its reboot. */
const HU_OK = { patch: { 0x63: { refuse: false, silentAfterReset: 0 } } };
const sigsOk = (mods, keys) => [LAYOUTS.l44ED, LAYOUTS.l7083].every((lay) =>
    crypto.verifyCafd(contentOf(lay, mods[0x40].pages), mods[0x40].pages[sysOf(lay).sig.did], keys.bdc.ncd));
const clonePages = (pg) => { const o = {}; Object.keys(pg).forEach((k) => { o[k] = Buffer.from(pg[k]); }); return o; };
const samePages = (now, want) => Object.keys(want).every((d) => now[d] && now[d].equals(want[d]));
const sessionReqs = (log) => log.filter((l) => /^[0-9a-f]{2} (10|27|2e|31|11)/.test(l));
const stateFile = (p, addr) => path.join(p.state, ('0' + addr.toString(16).toUpperCase()).slice(-2) + '.json');
const stateOf = (p, addr) => JSON.parse(fs.readFileSync(stateFile(p, addr)));
async function fails(run) { try { await run(); } catch (e) { return e; } return null; }
function wrapSend(ctx, fn) {   // fn(addr, sid, data, opts, go) where go() sends for real
    const t0 = ctx.t.send;
    ctx.t.send = function (a, sid, d, o) { return fn(a, sid, d, o, () => t0.call(ctx.t, a, sid, d, o)); };
    return () => { ctx.t.send = t0; };
}
const isDid = (d, did) => d[0] === parseInt(did.slice(0, 2), 16) && d[1] === parseInt(did.slice(2), 16);
function failFirstWrite(ctx, mods, addr, did) {   // the first write of `did` is refused, later ones pass
    mods[addr].failWriteDid = did;
    let seen = 0;
    return wrapSend(ctx, (a, sid, d, o, go) => {
        if (a === addr && sid === 0x2e && isDid(d, did) && seen++ > 0) mods[addr].failWriteDid = null;
        return go();
    });
}
function flipAfterReset(ctx, addr, did, byte, bits) {   // the first read of `did` after the 11 01 comes back with bits flipped
    let reset = false, flipped = false;
    return wrapSend(ctx, (a, sid, d, o, go) => {
        if (a === addr && sid === 0x11) reset = true;
        const r = go();
        if (!reset || flipped || a !== addr || sid !== 0x22 || !isDid(d, did)) return r;
        flipped = true;
        return r.then((u) => { if (!u) return u; const v = Buffer.from(u); v[3 + byte] ^= bits; return v; });
    });
}
function eraseBdc(mods) {   // what an interrupted coding leaves: CAF_IDs erased, signatures and CPS gone
    const pg = mods[0x40].pages;
    pg['3517'] = Buffer.from(ERASED); pg['3455'] = Buffer.from(ERASED);
    pg['3518'] = Buffer.alloc(132); pg['3456'] = Buffer.alloc(132);
    mods[0x40].cps = Buffer.alloc(7, 0xff);
}
function resignHu(mods, keys) {
    const pg = mods[0x63].pages;
    pg['3016'] = crypto.signCafd(contentOf(LAYOUTS.l3E52, pg), keys.hu.ncd);
}
function flipSignedAfterReset(ctx, mods, keys) {   // after the BDC's first 11 01, 3510 bit 5 flips in the module and its CAFD is re-signed
    let done1 = false;
    return wrapSend(ctx, (a, sid, d, o, go) => {
        const r = go();
        if (done1 || a !== 0x40 || sid !== 0x11) return r;
        done1 = true;
        return r.then((u) => {
            const pg = mods[0x40].pages;
            pg['3510'][11] ^= 0x20;
            pg['3518'] = crypto.signCafd(contentOf(LAYOUTS.l44ED, pg), keys.bdc.ncd);
            return u;
        });
    });
}
const pendFile = (p) => path.join(p.state, 'pending_verify.json');
const writes = (log, a) => log.filter((l) => l.indexOf(a + ' ') === 0 && /^[0-9a-f]{2} (10|27|2e|31|11)/.test(l));
function addField(ctx, p, id, version, did, field) {   // a field the fixture lacks, in this test's database only
    const f = path.join(p.db, 'cafd', id, version + '.json.gz');
    const lay = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'));
    lay.datagroups.filter((g) => g.did === did)[0].fields.push(Object.assign({ name: 'TEST', values: [] }, field));
    fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(lay)));
    ctx.db = openDb(p.db);
}
function useKey(ctx, btld) {   // a copy of the key the test may spoil
    const k0 = ctx.db.key;
    const key = JSON.parse(JSON.stringify(k0.call(ctx.db, btld)));
    ctx.db.key = (b) => (b === btld ? key : k0.call(ctx.db, b));
    return key;
}

(async () => {
    await test('code: comfort close off on the BDC, whole module, restart, verified, confirmed', async () => {
        const { p, fx, mods, car, ctx } = await setup();
        const r = await jobs.code(ctx, 0x40, OFF);
        ok(r.ok);
        eq(mods[0x40].pages['3510'][11], 0x9b);
        ok(sigsOk(mods, fx.keys));
        eq(mods[0x40].resets, 1);
        eq(r.module.state, 'confirmed');
        eq(backup.list(p).filter((b) => b.kind === 'pre-write').length, 1);
        ok(car.log.filter((l) => / 2e/.test(l)).length === 10);
    });
    await test('code: HU refuses the coding session: nothing written, learned refused', async () => {
        const { p, car, ctx } = await setup();
        let err = null;
        try { await jobs.code(ctx, 0x63, [{ did: '3000', start: 0, end: 0, mask: 4, hex: '01' }]); } catch (e) { err = e; }
        ok(err && /refused|not answered/.test(err.message), err && err.message);
        ok(!car.log.some((l) => / 2e/.test(l)), 'no 2E');
        eq(JSON.parse(fs.readFileSync(path.join(p.state, '63.learn.json'))).refused.reason.length > 0, true);
    });
    await test('code: a failure after the first write restores the pre-write backup', async () => {
        const { fx, mods, ctx } = await setup({ patch: { 0x40: { failWriteDid: '3070' } } });
        const before = Buffer.from(mods[0x40].pages['3510']);
        let err = null;
        mods[0x40].failWriteDid = '3070';
        const t0 = ctx.t.send;
        let failedOnce = false;
        ctx.t.send = function (a, sid, d, o) {   // fail only the first attempt's 3070 write
            if (sid === 0x2e && d[0] === 0x30 && d[1] === 0x70 && failedOnce) mods[0x40].failWriteDid = null;
            if (sid === 0x2e && d[0] === 0x30 && d[1] === 0x70) failedOnce = true;
            return t0.call(ctx.t, a, sid, d, o);
        };
        try { await jobs.code(ctx, 0x40, OFF); } catch (e) { err = e; }
        ok(err && err.restored === true, err && err.message);
        ok(mods[0x40].pages['3510'].equals(before));
        ok(sigsOk(mods, fx.keys));
    });
    await test('code: an invalid module (erased, baseline known) is rewritten whole and becomes valid', async () => {
        const { fx, mods, ctx } = await setup();
        const pg = mods[0x40].pages;   // the coding gets erased after the baseline was taken
        pg['3517'] = Buffer.from('05ffffffffffffff', 'hex'); pg['3455'] = Buffer.from('05ffffffffffffff', 'hex');
        pg['3518'] = Buffer.alloc(132); pg['3456'] = Buffer.alloc(132);
        mods[0x40].cps = Buffer.alloc(7, 0xff);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        const r = await jobs.code(ctx, 0x40, OFF);
        ok(r.ok);
        ok(sigsOk(mods, fx.keys));
        eq(mods[0x40].cps.toString('latin1'), '0TEST01');
    });
    await test('code and restore refuse a module whose CAFD list is incomplete, before any session change', async () => {
        const { p, mods, car, ctx } = await setup();
        const base = backup.baselineOf(p, 'WBATESTVIN0TEST01', 0x40);
        mods[0x40].pages['3455'] = Buffer.from('05ffffffffffffff', 'hex');
        mods[0x40].pages['3456'] = Buffer.alloc(132);
        fs.unlinkSync(path.join(p.backups, base));   // no baseline: the CAFD versions cannot be recovered
        const m = await discovery.inspect(ctx, 0x40, null);
        eq(m.state, 'invalid');
        eq(m.cafds.length, 1);
        car.log.length = 0;
        for (const run of [() => jobs.code(ctx, 0x40, OFF), () => jobs.restore(ctx, 0x40, base)]) {
            let err = null;
            try { await run(); } catch (e) { err = e; }
            ok(err && /CAFD versions are unknown/.test(err.message) && /nothing was written/.test(err.message), err && err.message);
        }
        ok(!car.log.some((l) => / (10|27|2e|31|11) /.test(l)), car.log.join(' | '));
        eq(car.log.length, 0);
    });
    await test('restore: a backup comes back byte for byte with the car\'s own signature', async () => {
        const { p, mods, ctx } = await setup();
        const base = backup.baselineOf(p, 'WBATESTVIN0TEST01', 0x40);
        const orig = backup.pagesOf(backup.load(p, base));
        await jobs.code(ctx, 0x40, OFF);
        await jobs.restore(ctx, 0x40, base);
        Object.keys(orig).forEach((d) => ok(mods[0x40].pages[d].equals(orig[d]), d));
    });
    await test('restore all: only modules that differ from their baseline', async () => {
        const { ctx } = await setup();
        await jobs.code(ctx, 0x40, OFF);
        const r = await jobs.restoreAll(ctx, {});
        eq(r.results.map((x) => [x.addr, x.ok]), [[0x40, true]]);
    });
    await test('critical modules need the confirmation', async () => {
        const { ctx } = await setup();
        ctx.db.moduleName = () => 'DSC';
        await discovery.inspect(ctx, 0x40, null);
        let err = null;
        try { await jobs.code(ctx, 0x40, OFF); } catch (e) { err = e; }
        ok(err && /critical/.test(err.message), err && err.message);
        ok((await jobs.code(ctx, 0x40, OFF, { critical_confirmed: true })).ok);
    });
    await test('a value that does not fit is refused before anything is sent', async () => {
        const { car, ctx } = await setup();
        let err = null;
        try { await jobs.code(ctx, 0x40, [{ did: '3510', start: 11, end: 11, mask: 0x20, hex: '02' }]); } catch (e) { err = e; }
        ok(err && /fit/.test(err.message));
        ok(!car.log.some((l) => / 10|  ?2e| 27/.test(l)), 'only reads');
    });

    /* Fix 1: the automatic restore is never skipped once a write may have happened. */
    await test('fix 1: a job log that throws never stops a job: code completes and the module is coded', async () => {
        const { fx, mods, ctx } = await setup();
        ctx.log = () => { throw new Error('log broken'); };
        const r = await jobs.code(ctx, 0x40, OFF);
        ok(r.ok);
        eq(mods[0x40].pages['3510'][11], 0x9b);
        ok(sigsOk(mods, fx.keys));
    });
    await test('fix 1: a log that throws on "31 01 0F 01" and an error that is not a CodingError there: still restored', async () => {
        const { fx, mods, ctx } = await setup();
        const orig = clonePages(mods[0x40].pages);
        ctx.log = (l) => { if (/31 01 0F 01/.test(l)) throw new Error('log broken at 31 01 0F 01'); };
        let thrown = false;
        wrapSend(ctx, (a, sid, d, o, go) => {
            if (a === 0x40 && sid === 0x31 && !thrown) { thrown = true; throw new TypeError('transport broke'); }
            return go();
        });
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === true, err && err.message);
        ok(/coding failed \(transport broke\)/.test(err.message) && /restored from .*pre-write/.test(err.message), err.message);
        ok(samePages(mods[0x40].pages, orig), 'pages are the originals');
        ok(sigsOk(mods, fx.keys));
    });

    /* Fix 2: restore is as careful as code. */
    await test('fix 2: restore refuses unknown, read_only and keyless modules before any request', async () => {
        const { p, car, ctx } = await setup();
        const base = backup.baselineOf(p, VIN, 0x40);
        const st = stateOf(p, 0x40);
        for (const s of [['unknown', 'no SVK'], ['read_only', 'no key for BTLD 00005F9E']]) {
            fs.writeFileSync(stateFile(p, 0x40), JSON.stringify(Object.assign({}, st, { state: s[0], reason: s[1] })));
            const err = await fails(() => jobs.restore(ctx, 0x40, base));
            ok(err && !(err instanceof TypeError) && /cannot be restored/.test(err.message) && /nothing was written$/.test(err.message), s[0] + ': ' + (err && err.message));
        }
        fs.writeFileSync(stateFile(p, 0x40), JSON.stringify(st));
        ctx.db.key = () => null;
        for (const run of [() => jobs.restore(ctx, 0x40, base), () => jobs.code(ctx, 0x40, OFF)]) {
            const err = await fails(run);
            ok(err && !(err instanceof TypeError) && /no key/.test(err.message) && /nothing was written$/.test(err.message), err && err.message);
        }
        eq(car.log, []);
    });
    await test('fix 2: restore refuses a backup from another car', async () => {
        const { p, car, ctx } = await setup();
        const b = backup.load(p, backup.baselineOf(p, VIN, 0x40));
        const other = backup.save(p, Object.assign({}, b, { vin: 'WBAOTHERVIN000001', kind: 'manual' }), ctx.now());
        const err = await fails(() => jobs.restore(ctx, 0x40, other));
        ok(err && /the backup is from another car; nothing was written$/.test(err.message), err && err.message);
        eq(car.log, []);
    });
    await test('fix 2: restore reads the SVK live: another CAFD version or count is refused, erased entries are not', async () => {
        const { p, fx, mods, car, ctx } = await setup();
        const base = backup.baselineOf(p, VIN, 0x40);
        const orig = backup.pagesOf(backup.load(p, base));
        const keep = mods[0x40].pages['3455'];
        mods[0x40].pages['3455'] = svkLib.cafIdFor('00007083', '032_142_003');   // new software, state file not rescanned
        let err = await fails(() => jobs.restore(ctx, 0x40, base));
        ok(err && /the module's software changed since this backup; nothing was written$/.test(err.message), err && err.message);
        mods[0x40].pages['3455'] = keep;
        const undo = wrapSend(ctx, (a, sid, d, o, go) => go().then((u) => {   // one CAFD entry more than the backup has
            if (a !== 0x40 || sid !== 0x22 || !isDid(d, 'F101') || !u) return u;
            const s = Buffer.concat([u.slice(3), ERASED]);
            s.writeUInt16BE(u.readUInt16BE(5) + 1, 2);
            return Buffer.concat([u.slice(0, 3), s]);
        }));
        err = await fails(() => jobs.restore(ctx, 0x40, base));
        ok(err && /software changed since this backup; nothing was written$/.test(err.message), err && err.message);
        undo();
        eq(sessionReqs(car.log), []);
        eraseBdc(mods);   // erased CAF_IDs (an interrupted coding) are what a restore is for
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        ok((await jobs.restore(ctx, 0x40, base)).ok);
        ok(samePages(mods[0x40].pages, orig));
        ok(sigsOk(mods, fx.keys));
    });
    await test('fix 2: restore of a refusing module: pre-write backup saved, refusal learned, nothing written', async () => {
        const { p, car, ctx } = await setup();
        const err = await fails(() => jobs.restore(ctx, 0x63, backup.baselineOf(p, VIN, 0x63)));
        ok(err && /HU_MGU refused coding \(.+\); nothing was written$/.test(err.message), err && err.message);
        ok(!car.log.some((l) => / 2e/.test(l)), 'no 2E');
        ok(JSON.parse(fs.readFileSync(path.join(p.state, '63.learn.json'))).refused.reason.length > 0);
        eq(backup.list(p).filter((b) => b.kind === 'pre-write' && b.addr === 0x63).length, 1);
    });
    await test('fix 2: restore: a failure after writing started puts the module back from the pre-write backup', async () => {
        const { p, fx, mods, ctx } = await setup();
        const base = backup.baselineOf(p, VIN, 0x40);
        await jobs.code(ctx, 0x40, OFF);
        const coded = clonePages(mods[0x40].pages);
        failFirstWrite(ctx, mods, 0x40, '3070');
        const err = await fails(() => jobs.restore(ctx, 0x40, base));
        ok(err && err.restored === true && /restoring .* failed/.test(err.message) && /restored from .*pre-write/.test(err.message), err && err.message);
        ok(samePages(mods[0x40].pages, coded), 'back as before the restore');
        ok(sigsOk(mods, fx.keys));
        eq(backup.list(p).filter((b) => b.kind === 'pre-write').length, 2);
    });
    await test('fix 2: restore: a failure on a module that was already incomplete says it is left incomplete', async () => {
        const { p, mods, ctx } = await setup();
        const base = backup.baselineOf(p, VIN, 0x40);
        eraseBdc(mods);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        mods[0x40].failWriteDid = '3070';
        const err = await fails(() => jobs.restore(ctx, 0x40, base));
        ok(err && err.restored === false && /left incomplete/.test(err.message) && /retr/.test(err.message), err && err.message);
    });

    /* Fix 3: truth after a successful write. */
    await test('fix 3: a restart that fails after the write was accepted says so and restores nothing', async () => {
        const { p, fx, mods, car, ctx } = await setup();
        const before = stateOf(p, 0x40).updated;
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x11 ? Promise.resolve(Buffer.from([0x7f, 0x11, 0x22])) : go()));
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && /written and accepted by the module's check \(31 01 0F 01\)/.test(err.message) && /only the restart failed/.test(err.message), err && err.message);
        eq(err.restored, undefined);
        eq(mods[0x40].pages['3510'][11], 0x9b);
        ok(sigsOk(mods, fx.keys));
        eq(car.log.filter((l) => / 2e/.test(l)).length, 10);
        ok(stateOf(p, 0x40).updated !== before, 'state file refreshed');
    });
    await test('fix 3: code: a value that reads back wrong after the restart is restored from the pre-write backup', async () => {
        const { fx, mods, ctx } = await setup();
        const orig = clonePages(mods[0x40].pages);
        flipSignedAfterReset(ctx, mods, fx.keys);   // M10: signed, so the value check (not the signature check) finds it
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === true && /after the restart/.test(err.message) && /restored from .*pre-write/.test(err.message), err && err.message);
        ok(/the check after the restart failed \(3510 11-11\/32 reads 01, not 00\)/.test(err.message), err.message);
        ok(samePages(mods[0x40].pages, orig), 'pages are the originals');
        ok(sigsOk(mods, fx.keys));
    });
    await test('fix 3: restore: a module that differs from the backup after the restart is reported so', async () => {
        const { p, ctx } = await setup();
        const base = backup.baselineOf(p, VIN, 0x40);
        await jobs.code(ctx, 0x40, OFF);
        flipAfterReset(ctx, 0x40, '3510', 11, 0x20);
        const err = await fails(() => jobs.restore(ctx, 0x40, base));
        ok(err && /does not match the backup after the restart/.test(err.message), err && err.message);
    });
    await test('fix 3: after a refused session: 10 01 is sent and the state file says refused', async () => {
        const { p, car, ctx } = await setup();
        eq(stateOf(p, 0x63).state, 'ready');
        await fails(() => jobs.code(ctx, 0x63, HU_ON));
        const i = car.log.indexOf('63 1041');
        ok(i >= 0 && car.log.indexOf('63 1001', i) > i, car.log.join(' | '));
        eq(stateOf(p, 0x63).state, 'refused');
    });

    /* Fix 4: strict values. */
    await test('fix 4: a value that is not hex of the field\'s exact width is refused before any request', async () => {
        const { car, ctx } = await setup();
        const one = (hex) => ({ did: '3510', start: 11, end: 11, mask: 0x20, hex });
        const two = (hex) => ({ did: '3070', start: 0, end: 1, mask: 0xff, hex });
        for (const c of [one('1'), one('0x1'), one('0z'), one(1), one('001'), two('01zz'), two('7ff'), two('7fff00'), two(0x7fff)]) {
            const err = await fails(() => jobs.code(ctx, 0x40, [c]));
            ok(err && /value .* does not fit .*; nothing was written$/.test(err.message), JSON.stringify(c.hex) + ': ' + (err && err.message));
        }
        eq(car.log, []);
    });
    await test('fix 4: lowercase values are accepted and written normalized', async () => {
        const { fx, mods, ctx } = await setup();
        const r = await jobs.code(ctx, 0x40, [{ did: '3070', start: 0, end: 1, mask: 0xff, hex: '7ffe' }]);
        ok(r.ok);
        eq(mods[0x40].pages['3070'].slice(0, 2).toString('hex'), '7ffe');
        ok(sigsOk(mods, fx.keys));
    });

    /* Fix 5: an empty change list is a repair, only for an invalid module. */
    await test('fix 5: code with no change is refused unless the module is invalid', async () => {
        const { fx, mods, car, ctx } = await setup();
        const err = await fails(() => jobs.code(ctx, 0x40, []));
        ok(err && /nothing to change/.test(err.message), err && err.message);
        eq(car.log, []);
        eraseBdc(mods);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        const r = await jobs.code(ctx, 0x40, []);
        ok(r.ok);
        ok(sigsOk(mods, fx.keys));
        eq(r.module.state, 'confirmed');
    });

    /* Fix 6: restore all. */
    await test('fix 6: restore all restores the head unit last', async () => {
        const { p, car, ctx } = await setup(HU_OK);
        await jobs.code(ctx, 0x40, OFF);
        await jobs.code(ctx, 0x63, HU_ON);
        fs.unlinkSync(pendFile(p));   // B1: restore all waits while a check of the head unit is pending
        const cj = JSON.parse(fs.readFileSync(path.join(p.state, 'car.json')));
        cj.modules.sort((a, b) => b.addr - a.addr);   // the head unit first in car.json
        fs.writeFileSync(path.join(p.state, 'car.json'), JSON.stringify(cj));
        car.log.length = 0;
        const r = await jobs.restoreAll(ctx, {});
        eq(r.results.map((x) => [x.addr, x.ok]), [[0x40, true], [0x63, true]]);
        const w = car.log.filter((l) => / 2e/.test(l)).map((l) => l.slice(0, 2));
        ok(w.lastIndexOf('40') < w.indexOf('63'), w.join(','));
    });
    await test('fix 6: restore all lists modules without a baseline; an invalid one without a baseline fails', async () => {
        const { p, mods, ctx } = await setup();
        fs.unlinkSync(path.join(p.backups, backup.baselineOf(p, VIN, 0x63)));
        fs.unlinkSync(path.join(p.backups, backup.baselineOf(p, VIN, 0x40)));
        mods[0x40].pages['3455'] = Buffer.from(ERASED);
        mods[0x40].pages['3456'] = Buffer.alloc(132);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        const r = await jobs.restoreAll(ctx, {});
        eq(r.ok, false);
        eq(r.results, [{ addr: 0x40, ok: false, message: 'invalid and no baseline to restore' }, { addr: 0x63, ok: true, message: 'no baseline: skipped' }]);
    });

    /* Fix 7: completeness before the critical confirmation. */
    await test('fix 7: an incomplete critical module is reported incomplete before the confirmation is asked', async () => {
        const { p, mods, car, ctx } = await setup();
        ctx.db.moduleName = () => 'DSC';
        const base = backup.baselineOf(p, VIN, 0x40);
        mods[0x40].pages['3455'] = Buffer.from(ERASED);
        mods[0x40].pages['3456'] = Buffer.alloc(132);
        fs.unlinkSync(path.join(p.backups, base));
        const m = await discovery.inspect(ctx, 0x40, null);
        ok(m.critical && m.state === 'invalid');
        car.log.length = 0;
        for (const run of [() => jobs.code(ctx, 0x40, OFF), () => jobs.restore(ctx, 0x40, base)]) {
            const err = await fails(run);
            ok(err && /CAFD versions are unknown/.test(err.message) && !/critical/.test(err.message), err && err.message);
        }
        eq(car.log, []);
    });

    /* Fix 8: an erased pre-write backup is no restore source. */
    await test('fix 8: code on an invalid module: a failed write is put back from the baseline', async () => {
        const { p, fx, mods, ctx } = await setup();
        const orig = backup.pagesOf(backup.load(p, backup.baselineOf(p, VIN, 0x40)));
        eraseBdc(mods);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        failFirstWrite(ctx, mods, 0x40, '3070');
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === true && /baseline/.test(err.message), err && err.message);
        ok(samePages(mods[0x40].pages, orig), 'pages are the baseline');
        ok(sigsOk(mods, fx.keys));
        eq(mods[0x40].cps.toString('latin1'), '0TEST01');
    });
    await test('fix 8: code on an invalid module without a matching baseline says no valid backup exists', async () => {
        const { p, mods, ctx } = await setup();
        eraseBdc(mods);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        fs.unlinkSync(path.join(p.backups, backup.baselineOf(p, VIN, 0x40)));
        mods[0x40].failWriteDid = '3070';
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === false && /no valid backup/.test(err.message), err && err.message);
    });

    /* Fix 9: the check after a head unit reboot. */
    await test('fix 9: HU code writes pending_verify.json before the restart; verifyPending confirms and removes it', async () => {
        const { p, mods, ctx, reboot } = await setup(HU_OK);
        const file = path.join(p.state, 'pending_verify.json');
        let atReset = null;
        wrapSend(ctx, (a, sid, d, o, go) => {
            if (a === 0x63 && sid === 0x11) atReset = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : false;
            return go();
        });
        ok((await jobs.code(ctx, 0x63, HU_ON)).ok);
        ok(atReset && atReset.addr === 0x63 && atReset.verify.kind === 'code', JSON.stringify(atReset));
        eq(atReset.verify.changes, HU_ON);
        eq(mods[0x63].pages['3000'][0], 0xdc);
        ok(fs.existsSync(file));
        reboot();
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok, v && v.message);
        ok(!fs.existsSync(file));
        eq(await jobs.verifyPending(ctx), null);
    });
    await test('fix 9: verifyPending keeps the file while the module cannot be read, then checks the coded values', async () => {
        const { p, fx, mods, ctx, reboot } = await setup(HU_OK);
        const file = path.join(p.state, 'pending_verify.json');
        await jobs.code(ctx, 0x63, HU_ON);
        reboot();
        const undo = wrapSend(ctx, (a, sid, d, o, go) => (a === 0x63 ? Promise.resolve(null) : go()));
        const err = await fails(() => jobs.verifyPending(ctx));
        ok(err && /could not read the module .*; it is checked again at the next start of the service \(restart the head unit\)$/.test(err.message) &&
            !/Verify|retried|nothing was written/.test(err.message), err && err.message);   // M8, B2
        eq(err.retry, true);   // B2: the one failure worth retrying
        ok(fs.existsSync(file), 'kept for a retry');
        undo();
        mods[0x63].pages['3000'][0] &= ~4;   // the value did not stay, the signature still verifies
        resignHu(mods, fx.keys);
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && /3000/.test(v.message), v && v.message);
        ok(!fs.existsSync(file));
    });
    await test('fix 9: verifyPending after a HU restore compares the pages with the backup', async () => {
        const { p, fx, mods, car, ctx, reboot } = await setup(HU_OK);
        const file = path.join(p.state, 'pending_verify.json');
        const base = backup.baselineOf(p, VIN, 0x63);
        await jobs.code(ctx, 0x63, HU_ON);
        reboot();
        ok((await jobs.verifyPending(ctx)).ok);
        await jobs.restore(ctx, 0x63, base);
        reboot();
        const spec = JSON.parse(fs.readFileSync(file)).verify;   // I3: the spec also holds the pre-write backup and the CAFDs
        eq([spec.kind, spec.file, spec.cafds], ['restore', base, [{ id: '00003E52', version: '008_010_128' }]]);
        ok(/pre-write/.test(spec.pre), spec.pre);
        mods[0x63].pages['3000'][5] ^= 1;   // differs from the backup, the signature still verifies
        resignHu(mods, fx.keys);
        const spoiled = Buffer.from(mods[0x63].pages['3000']);
        car.log.length = 0;
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && /3000/.test(v.message) && /backup/.test(v.message), v && v.message);
        ok(!fs.existsSync(file));
        eq(v.restored, undefined);   // B13, B14: pages that merely differ are reported, as for any other module
        eq(writes(car.log, '63'), []);
        ok(mods[0x63].pages['3000'].equals(spoiled));
    });

    /* Fix B (review B). */
    await test('B I1: changes that set the same bits to different values are refused before any request', async () => {
        const { p, car, ctx } = await setup();
        addField(ctx, p, '000044ED', '008_034_241', '3510', { start: 11, end: 11, mask: 0x60 });
        addField(ctx, p, '000044ED', '008_034_241', '3510', { start: 10, end: 11, mask: 0xff });
        const bit5 = (hex) => ({ did: '3510', start: 11, end: 11, mask: 0x20, hex });
        const cases = [
            [[bit5('00'), bit5('01')], 'changes 3510 11-11/32 = 00 and 3510 11-11/32 = 01'],
            [[bit5('01'), { did: '3510', start: 11, end: 11, mask: 0x60, hex: '02' }], 'changes 3510 11-11/32 = 01 and 3510 11-11/96 = 02'],
            [[{ did: '3510', start: 10, end: 11, mask: 0xff, hex: '0000' }, bit5('01')], 'changes 3510 10-11/255 = 0000 and 3510 11-11/32 = 01']
        ];
        for (const c of cases) {
            const err = await fails(() => jobs.code(ctx, 0x40, c[0]));
            ok(err && err.message === c[1] + ' set the same bits to different values; nothing was written', err && err.message);
        }
        eq(car.log, []);
        const r = await jobs.code(ctx, 0x40, [bit5('01'), { did: '3510', start: 11, end: 11, mask: 0x60, hex: '01' }]);   // overlapping, same values
        ok(r.ok);
    });
    await test('B I2: code reads the SVK live: software changed since the scan is refused with only reads; the pre-write backup holds the live SVK', async () => {
        const { p, fx, mods, car, ctx } = await setup();
        const dg = (did, cls, name, length) => ({ did, cls, name, length, hash: 'x', group: null, fields: [] });
        const lay = { cafd: 'cafd_0000aaaa.caf.001_001_001', id: '0000AAAA', version: '001_001_001',
            datagroups: [dg('4000', 'USER', '.', 4), dg('4001', 'SYSTEM', 'TL_ID', 5), dg('4002', 'SYSTEM', 'CAF_ID', 8), dg('4003', 'SYSTEM', 'SIGNATURE', 132)] };
        const pg = mods[0x40].pages;
        pg['4000'] = Buffer.from('01020304', 'hex'); pg['4001'] = Buffer.alloc(5); pg['4002'] = svkLib.cafIdFor('0000AAAA', '001_001_001');
        pg['4003'] = crypto.signCafd(contentOf(lay, pg), fx.keys.bdc.ncd);
        mods[0x40].layouts.push(lay);   // flashed after the scan: one CAFD more, the state file still lists two
        const changed = /^BDC_BODY3: the module's software changed since the last scan: scan first; nothing was written$/;
        let err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && changed.test(err.message), err && err.message);
        mods[0x40].layouts.pop();
        const undo = wrapSend(ctx, (a, sid, d, o, go) => go().then((u) => {   // one erased CAFD entry more than the state lists
            if (a !== 0x40 || sid !== 0x22 || !isDid(d, 'F101') || !u) return u;
            const s = Buffer.concat([u.slice(3), ERASED]);
            s.writeUInt16BE(u.readUInt16BE(5) + 1, 2);
            return Buffer.concat([u.slice(0, 3), s]);
        }));
        err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && changed.test(err.message), err && err.message);
        undo();
        ok(car.log.length > 0 && car.log.every((l) => /^[0-9a-f]{2} 22/.test(l)), car.log.join(' | '));
        const st = stateOf(p, 0x40);
        const live = st.svk;
        fs.writeFileSync(stateFile(p, 0x40), JSON.stringify(Object.assign({}, st, { svk: 'abcd' + live.slice(4) })));   // a stale SVK header
        ok((await jobs.code(ctx, 0x40, OFF)).ok);
        const pre = backup.list(p).filter((b) => b.kind === 'pre-write' && b.addr === 0x40)[0];
        eq(backup.load(p, pre.file).svk, live);
    });
    await test('B I3: HU code and restore: pending file with pre and CAFDs, 10 03 and 11 01, then nothing more to the head unit', async () => {
        const { p, mods, car, ctx } = await setup(HU_OK);   // the fake head unit keeps answering after its 11 01
        const r = await jobs.code(ctx, 0x63, HU_ON);
        eq(r, { ok: true, pending: true, message: 'HU_MGU: restarting the head unit; the check finishes after the reboot' });
        let i = car.log.indexOf('63 1101');
        ok(i > 0 && car.log[i - 1] === '63 1003', car.log.join(' | '));
        eq(car.log.slice(i + 1).filter((l) => /^63 /.test(l)), []);
        eq(mods[0x63].resets, 1);
        let spec = JSON.parse(fs.readFileSync(pendFile(p))).verify;
        eq([spec.kind, spec.changes, spec.cafds], ['code', HU_ON, [{ id: '00003E52', version: '008_010_128' }]]);
        ok(/pre-write/.test(spec.pre) && fs.existsSync(path.join(p.backups, spec.pre)), spec.pre);
        const base = backup.baselineOf(p, VIN, 0x63);
        fs.unlinkSync(pendFile(p));   // B1: the next head-unit job waits for this check
        car.log.length = 0;
        const r2 = await jobs.restore(ctx, 0x63, base);
        eq(r2, { ok: true, pending: true, message: 'HU_MGU: restarting the head unit; the check finishes after the reboot' });
        i = car.log.indexOf('63 1101');
        ok(i > 0 && car.log[i - 1] === '63 1003', car.log.join(' | '));
        eq(car.log.slice(i + 1).filter((l) => /^63 /.test(l)), []);
        spec = JSON.parse(fs.readFileSync(pendFile(p))).verify;
        eq([spec.kind, spec.file, spec.cafds], ['restore', base, [{ id: '00003E52', version: '008_010_128' }]]);
        ok(/pre-write/.test(spec.pre) && fs.existsSync(path.join(p.backups, spec.pre)), spec.pre);
    });
    await test('B I3: other modules return the message and the module state', async () => {
        const { p, ctx } = await setup();
        const r = await jobs.code(ctx, 0x40, OFF);
        eq([r.ok, r.message, r.module.state], [true, 'coded and verified', 'confirmed']);
        const r2 = await jobs.restore(ctx, 0x40, backup.baselineOf(p, VIN, 0x40));
        eq([r2.ok, r2.message, r2.module.state], [true, 'restored and verified', 'confirmed']);
    });
    await test('B M7: a head unit that refuses its 11 01: pending file deleted, the message says it did not restart', async () => {
        const { p, mods, ctx } = await setup(HU_OK);
        const sent = [];
        wrapSend(ctx, (a, sid, d, o, go) => {
            sent.push(a.toString(16) + ' ' + sid.toString(16));
            return a === 0x63 && sid === 0x11 ? Promise.resolve(Buffer.from([0x7f, 0x11, 0x22])) : go();
        });
        const err = await fails(() => jobs.code(ctx, 0x63, HU_ON));
        ok(err && /written and accepted by the module's check \(31 01 0F 01\)/.test(err.message) && /the head unit did not restart/.test(err.message), err && err.message);
        ok(!fs.existsSync(pendFile(p)), 'no pending check for a reboot that does not come');
        const i = sent.indexOf('63 11');
        ok(i > 0, sent.join(','));
        eq(sent.slice(i + 1).filter((l) => /^63 /.test(l)), []);
        eq(mods[0x63].resets, undefined);
        eq(mods[0x63].pages['3000'][0], 0xdc);
    });
    await test('B M10: the head unit pending file cannot be saved: the head unit is not restarted', async () => {
        const { p, car, ctx } = await setup(HU_OK);
        let made = false;   // a directory where the file goes, made once writing started (B1 refuses a job while one is there)
        wrapSend(ctx, (a, sid, d, o, go) => { if (a === 0x63 && sid === 0x2e && !made) { made = true; fs.mkdirSync(pendFile(p)); } return go(); });
        const err = await fails(() => jobs.code(ctx, 0x63, HU_ON));
        ok(err && /written and accepted/.test(err.message) && /could not be saved/.test(err.message) && /not restarted/.test(err.message), err && err.message);
        ok(!car.log.some((l) => /^63 11/.test(l)), car.log.join(' | '));
    });
    await test('B M10: a read failure after the restart says so and restores nothing', async () => {
        const { mods, car, ctx } = await setup();
        let reset = false, failed = false;
        wrapSend(ctx, (a, sid, d, o, go) => {
            if (a === 0x40 && sid === 0x11) reset = true;
            if (reset && !failed && a === 0x40 && sid === 0x22 && isDid(d, '3510')) { failed = true; return Promise.resolve(null); }
            return go();
        });
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && /the module restarted, but reading it back failed/.test(err.message) && err.restored === undefined, err && err.message);
        eq(mods[0x40].pages['3510'][11], 0x9b);
        eq(car.log.filter((l) => /^40 2e/.test(l)).length, 10);
    });
    await test('B M10: the pending spec holds the values normalized (lowercase input)', async () => {
        const { p, ctx, reboot } = await setup(HU_OK);
        addField(ctx, p, '00003E52', '008_010_128', '3000', { start: 1, end: 2, mask: 0xff });
        const changes = [{ did: '3000', start: 0, end: 0, mask: 4, hex: '01' }, { did: '3000', start: 1, end: 2, mask: 0xff, hex: 'abcd' }];
        ok((await jobs.code(ctx, 0x63, changes)).pending);
        eq(JSON.parse(fs.readFileSync(pendFile(p))).verify.changes.map((c) => c.hex), ['01', 'ABCD']);
        reboot();
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok, v && v.message);
    });
    await test('B I4: restore all does not restore the head unit after a module failed', async () => {
        const { p, mods, car, ctx } = await setup(HU_OK);
        await jobs.code(ctx, 0x40, OFF);
        await jobs.code(ctx, 0x63, HU_ON);
        fs.unlinkSync(pendFile(p));
        mods[0x40].failWriteDid = '3070';   // the BDC restore fails, and so does putting it back
        car.log.length = 0;
        const r = await jobs.restoreAll(ctx, {});
        eq(r.ok, false);
        eq(r.results.map((x) => [x.addr, x.ok]), [[0x40, false], [0x63, false]]);
        eq(r.results[1].message, 'not restored: 1 module(s) failed first; restore the head unit on its own');
        eq(writes(car.log, '63'), []);
        ok(!fs.existsSync(pendFile(p)));
        eq(mods[0x63].pages['3000'][0], 0xdc);
    });
    await test('B I4: restore all returns before the head unit reboot, with the results so far and a pending HU entry', async () => {
        const { p, car, ctx } = await setup(HU_OK);
        await jobs.code(ctx, 0x40, OFF);
        await jobs.code(ctx, 0x63, HU_ON);
        fs.unlinkSync(pendFile(p));   // B1: restore all waits while a check of the head unit is pending
        car.log.length = 0;
        const r = await jobs.restoreAll(ctx, {});
        eq(r.ok, true);
        eq(r.results, [{ addr: 0x40, ok: true, message: 'restored to baseline' },
            { addr: 0x63, ok: true, pending: true, message: 'restarting; the check finishes after the reboot' }]);
        const i = car.log.indexOf('63 1101');
        ok(i > 0, car.log.join(' | '));
        eq(car.log.slice(i + 1), []);
        eq(JSON.parse(fs.readFileSync(pendFile(p))).verify.kind, 'restore');
    });
    await test('B M16: without the confirmation restore all neither reads nor writes critical modules, so the head unit waits too', async () => {
        const { p, car, ctx } = await setup(HU_OK);
        await jobs.code(ctx, 0x40, OFF);
        await jobs.code(ctx, 0x63, HU_ON);
        fs.unlinkSync(pendFile(p));
        const name0 = ctx.db.moduleName;
        ctx.db.moduleName = (a, ids) => (a === 0x40 ? 'DSC' : name0.call(ctx.db, a, ids));
        ok((await discovery.inspect(ctx, 0x40, null)).critical);
        car.log.length = 0;
        const r = await jobs.restoreAll(ctx, {});
        eq(r.results, [{ addr: 0x40, ok: false, message: 'critical module: needs the confirmation; nothing was written' },
            { addr: 0x63, ok: false, message: 'not restored: 1 module(s) failed first; restore the head unit on its own' }]);
        ok(!car.log.some((l) => /^40 /.test(l)), car.log.join(' | '));
        eq(writes(car.log, '63'), []);
    });
    await test('B I5: a failed check after the reboot puts the head unit back once from pre, with no restart and no new pending file', async () => {
        const { p, fx, mods, car, ctx, reboot } = await setup(HU_OK);
        const orig = clonePages(mods[0x63].pages);
        await jobs.code(ctx, 0x63, HU_ON);
        reboot();
        const pre = JSON.parse(fs.readFileSync(pendFile(p))).verify.pre;
        mods[0x63].pages['3000'][0] &= ~4;   // after the reboot the value did not stay; the signature verifies
        resignHu(mods, fx.keys);
        const resets = mods[0x63].resets;
        car.log.length = 0;
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && v.restored === true, v && v.message);
        ok(v.message.indexOf('HU_MGU: after the reboot 3000 0-0/4 reads 00, not 01') === 0, v.message);
        ok(v.message.indexOf('restored from ' + pre) > 0 && /takes effect at the head unit's next restart/.test(v.message), v.message);
        ok(samePages(mods[0x63].pages, orig), 'the head unit is as before the coding');
        eq(mods[0x63].resets, resets);
        ok(!car.log.some((l) => /^63 11/.test(l)), car.log.join(' | '));
        ok(!fs.existsSync(pendFile(p)));
        eq(await jobs.verifyPending(ctx), null);
    });
    await test('B I5: a put-back after the reboot that fails says so and names the backup', async () => {
        const { p, fx, mods, ctx, reboot } = await setup(HU_OK);
        await jobs.code(ctx, 0x63, HU_ON);
        reboot();
        const pre = JSON.parse(fs.readFileSync(pendFile(p))).verify.pre;
        mods[0x63].pages['3000'][0] &= ~4;
        resignHu(mods, fx.keys);
        mods[0x63].failWriteDid = '3016';
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && v.restored === false, v && v.message);
        ok(/failed too/.test(v.message) && v.message.indexOf('restore it from ' + pre + ' in Backups') > 0, v.message);
        ok(!fs.existsSync(pendFile(p)));
    });
    await test('B M8: verifyPending takes the CAFD list from the spec; it cannot run without the state, and never says nothing was written', async () => {
        const { p, ctx, reboot } = await setup(HU_OK);
        await jobs.code(ctx, 0x63, HU_ON);
        reboot();
        const pend = JSON.parse(fs.readFileSync(pendFile(p)));
        fs.writeFileSync(pendFile(p), JSON.stringify(Object.assign(pend, { boot_id: null })));   // G1/G2: a boot it cannot tell keeps the file
        const st = stateOf(p, 0x63);
        fs.unlinkSync(stateFile(p, 0x63));
        const err = await fails(() => jobs.verifyPending(ctx));
        ok(err && /the check after the reboot cannot run: .*; it is checked again at the next start of the service \(restart the head unit\)$/.test(err.message) &&
            !/nothing was written|Verify/.test(err.message), err && err.message);   // B2
        ok(!err.retry, 'not worth a retry');
        ok(fs.existsSync(pendFile(p)));
        fs.writeFileSync(stateFile(p, 0x63), JSON.stringify(Object.assign({}, st, { cafds: [] })));   // a state that lost its CAFD list
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok, v && v.message);
        ok(!fs.existsSync(pendFile(p)));
    });
    await test('B M10: a pending restore spec whose backup is gone is not ok, writes nothing, and the file goes', async () => {
        const { p, car, ctx } = await setup(HU_OK);
        fs.writeFileSync(pendFile(p), JSON.stringify({ addr: 0x63, at: 'x', verify: { kind: 'restore', file: 'gone.json' } }));
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && /the backup gone\.json to compare with is gone/.test(v.message), v && v.message);
        ok(!fs.existsSync(pendFile(p)));
        eq(writes(car.log, '63'), []);
    });
    await test('B I6: the refresh keeps the VIN when F190 is silent; the baseline can then be restored', async () => {
        const { p, fx, mods, ctx } = await setup();
        delete ctx.vin;   // the runner's ctx has no VIN
        const base = backup.baselineOf(p, VIN, 0x40);
        const orig = backup.pagesOf(backup.load(p, base));
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x22 && isDid(d, 'F190') ? Promise.resolve(null) : go()));
        mods[0x40].failWriteDid = '3070';   // the coding fails and so does putting it back: the module is left erased
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === false, err && err.message);
        const st = stateOf(p, 0x40);
        eq([st.vin, st.state, st.cafds.length], [VIN, 'invalid', 2]);
        mods[0x40].failWriteDid = null;
        ok((await jobs.restore(ctx, 0x40, base)).ok);
        ok(samePages(mods[0x40].pages, orig));
        ok(sigsOk(mods, fx.keys));
    });
    await test('B I6: a refreshed state without a VIN keeps the one it had', async () => {
        const { p, ctx } = await setup();
        delete ctx.vin;
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x22 && isDid(d, 'F190') ? Promise.resolve(Buffer.from([0x62, 0xf1, 0x90])) : go()));
        const r = await jobs.code(ctx, 0x40, OFF);
        eq([r.module.vin, stateOf(p, 0x40).vin], [VIN, VIN]);
    });
    await test('B (a): after a failed check after the restart, the restored module is restarted', async () => {
        const { fx, mods, ctx } = await setup();
        const orig = clonePages(mods[0x40].pages);
        flipSignedAfterReset(ctx, mods, fx.keys);
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === true && /restored from .*pre-write/.test(err.message) && /restored and restarted/.test(err.message), err && err.message);
        eq(mods[0x40].resets, 2);
        ok(samePages(mods[0x40].pages, orig));
        ok(sigsOk(mods, fx.keys));
    });
    await test('B (a): when that restart fails, the message says the restored coding takes effect at the next restart', async () => {
        const { fx, mods, ctx } = await setup();
        flipSignedAfterReset(ctx, mods, fx.keys);
        let n = 0;
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x11 && ++n === 2 ? Promise.resolve(Buffer.from([0x7f, 0x11, 0x22])) : go()));
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === true && /restored; restart failed: ECUReset refused \(7F 11 22\), it takes effect at the next restart/.test(err.message), err && err.message);
        eq(mods[0x40].resets, 1);
    });
    await test('B (b): restore refuses a backup that is not complete and signed, before any request', async () => {
        const { p, car, ctx } = await setup();
        const b = backup.load(p, backup.baselineOf(p, VIN, 0x40));
        b.cafds[0].pages['3518'] = '00'.repeat(132);
        const rel = backup.save(p, Object.assign({}, b, { kind: 'manual' }), ctx.now());
        const err = await fails(() => jobs.restore(ctx, 0x40, rel));
        eq(err && err.message, 'BDC_BODY3: the backup ' + rel + ' is not complete and signed; nothing was written');
        eq(car.log, []);
    });
    await test('B M10: putBack refuses a baseline of another VIN, of other CAFD versions, or unsigned', async () => {
        const spoils = [(b) => { b.vin = 'WBAOTHERVIN000001'; }, (b) => { b.cafds[1].version = '032_142_003'; }, (b) => { b.cafds[0].pages['3518'] = '00'.repeat(132); }];
        for (const spoil of spoils) {
            const { p, mods, car, ctx } = await setup();
            eraseBdc(mods);
            eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
            const f = path.join(p.backups, backup.baselineOf(p, VIN, 0x40));
            const b = JSON.parse(fs.readFileSync(f));
            spoil(b);
            fs.writeFileSync(f, JSON.stringify(b));
            failFirstWrite(ctx, mods, 0x40, '3070');   // a put-back from the baseline would succeed
            car.log.length = 0;
            const err = await fails(() => jobs.code(ctx, 0x40, OFF));
            ok(err && err.restored === false && /no valid backup/.test(err.message), err && err.message);
            eq(car.log.filter((l) => /^40 2701/.test(l)).length, 1);   // no second session: nothing was put back
        }
    });
    await test('B M10: restore all with a state file without cafds compares with the baseline and refuses cleanly', async () => {
        const { p, car, ctx } = await setup();
        await jobs.code(ctx, 0x40, OFF);
        const st = stateOf(p, 0x40);
        delete st.cafds;
        fs.writeFileSync(stateFile(p, 0x40), JSON.stringify(st));
        car.log.length = 0;
        const r = await jobs.restoreAll(ctx, {});
        eq(r.results.map((x) => [x.addr, x.ok]), [[0x40, false]]);
        ok(/nothing was written$/.test(r.results[0].message) && !/Cannot read|undefined/.test(r.results[0].message), r.results[0].message);
        ok(car.log.indexOf('40 223510') >= 0, 'compared with the baseline');
        eq(writes(car.log, '40'), []);
    });
    await test('B M11: a key whose shape crypto.js cannot use is refused before any request', async () => {
        const { car, ctx } = await setup();
        const k0 = ctx.db.key;
        for (const spoil of [(k) => { delete k.l3.modulus_hex; }, (k) => { k.ncd.private_exponent_hex = 'xyz'; }, (k) => { k.l3.modulus_hex = 'abc'; }]) {
            ctx.db.key = k0;
            spoil(useKey(ctx, '00005F9E'));
            const err = await fails(() => jobs.code(ctx, 0x40, OFF));
            ok(err && /key for BTLD 00005F9E/.test(err.message) && /nothing was written$/.test(err.message), err && err.message);
        }
        eq(car.log, []);
    });
    await test('B M11: an L3 key that fails after 27 01 wrote nothing: no put-back, "nothing was written"', async () => {
        const { car, ctx } = await setup();
        const key = useKey(ctx, '00005F9E');
        wrapSend(ctx, (a, sid, d, o, go) => { if (a === 0x40 && sid === 0x27 && d[0] === 1) delete key.l3.modulus_hex; return go(); });
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && /nothing was written$/.test(err.message) && err.restored === undefined, err && err.message);
        eq(car.log.filter((l) => /^40 2701/.test(l)).length, 1);
        ok(!car.log.some((l) => /^40 2e/.test(l)));
    });
    await test('B M12: a rejection that is not an Error, after the first write, still puts the module back', async () => {
        const { fx, mods, ctx } = await setup();
        const orig = clonePages(mods[0x40].pages);
        let n = 0;
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x2e && ++n === 3 ? Promise.reject(undefined) : go()));
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === true && /coding failed \(undefined\)/.test(err.message), err && (err.message || String(err)));
        ok(samePages(mods[0x40].pages, orig));
        ok(sigsOk(mods, fx.keys));
    });
    await test('B M12: a baseline lookup that throws inside the put-back is reported, not thrown raw', async () => {
        const { mods, ctx } = await setup();
        eraseBdc(mods);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        failFirstWrite(ctx, mods, 0x40, '3070');
        const b0 = backup.baselineOf;
        let thrown = false;
        backup.baselineOf = function () { if (!thrown) { thrown = true; throw new Error('EIO: disk gone'); } return b0.apply(backup, arguments); };
        let err;
        try { err = await fails(() => jobs.code(ctx, 0x40, OFF)); } finally { backup.baselineOf = b0; }
        ok(err && err.restored === false && /coding failed/.test(err.message) && /EIO: disk gone/.test(err.message), err && err.message);
    });
    await test('B M12: a malformed car.json entry becomes a failed result; the other modules are still handled', async () => {
        const { p, ctx } = await setup();
        await jobs.code(ctx, 0x40, OFF);
        const cf = path.join(p.state, 'car.json');
        const cj = JSON.parse(fs.readFileSync(cf));
        cj.modules = [null, { name: 'NO_ADDR' }].concat(cj.modules);
        fs.writeFileSync(cf, JSON.stringify(cj));
        const r = await jobs.restoreAll(ctx, { critical_confirmed: true });
        eq(r.results.map((x) => [x.addr, x.ok]), [[null, false], [null, false], [0x40, true]]);
    });
    await test('B M13: a refresh that fails leaves the state unknown, naming the job; the result carries it', async () => {
        const { p, ctx } = await setup();
        let reads = 0;
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x22 && isDid(d, '3070') && ++reads === 3 ? Promise.resolve(null) : go()));
        const r = await jobs.code(ctx, 0x40, OFF);
        eq([r.ok, r.message], [true, 'coded and verified']);
        eq([r.module.state, r.module.vin, r.module.addr, r.module.name], ['unknown', VIN, 0x40, 'BDC_BODY3']);
        ok(/^not re-read after code: /.test(r.module.reason), r.module.reason);
        eq(stateOf(p, 0x40), r.module);
    });
    await test('B M13: a learned refusal is cleared once the write is accepted, even when the restart fails', async () => {
        const { p, ctx } = await setup();
        discovery.learn(p, 0x40, { refused: { reason: 'an old refusal', at: 'x' } });
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'refused');
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x11 ? Promise.resolve(Buffer.from([0x7f, 0x11, 0x22])) : go()));
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && /only the restart failed/.test(err.message), err && err.message);
        eq(stateOf(p, 0x40).state, 'ready');
    });
    await test('B M15: code refuses a module whose VIN is not known', async () => {
        const { p, car, ctx } = await setup();
        const st = stateOf(p, 0x40);
        fs.writeFileSync(stateFile(p, 0x40), JSON.stringify(Object.assign({}, st, { vin: null })));
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        eq(err && err.message, 'BDC_BODY3: the module\'s VIN is not known: scan first; nothing was written');
        eq(car.log, []);
    });
    /* Final fix (reviews 8b and 7c). */
    const svkPlusErased = (addr) => (a, sid, d, o, go) => go().then((u) => {   // one erased CAFD entry more in the SVK of addr
        if (a !== addr || sid !== 0x22 || !isDid(d, 'F101') || !u) return u;
        const s = Buffer.concat([u.slice(3), ERASED]);
        s.writeUInt16BE(u.readUInt16BE(5) + 1, 2);
        return Buffer.concat([u.slice(0, 3), s]);
    });
    await test('B1: the pending file holds the boot id; in the same boot the check sends nothing and keeps the file; after a reboot it runs', async () => {
        const { p, car, ctx, reboot } = await setup(HU_OK);
        await jobs.code(ctx, 0x63, HU_ON);
        eq(JSON.parse(fs.readFileSync(pendFile(p))).boot_id, 'boot-1');
        car.log.length = 0;
        const w = await jobs.verifyPending(ctx);
        eq(w, { ok: false, waiting: true, message: 'the head unit has not restarted yet; the check runs after its reboot' });
        eq(car.log, []);
        ok(fs.existsSync(pendFile(p)), 'the file stays for the check after the reboot');
        reboot();
        eq(await jobs.verifyPending(ctx), { ok: true, message: 'verified after the reboot' });
        ok(car.log.some((l) => /^63 22/.test(l)), car.log.join(' | '));
        ok(!fs.existsSync(pendFile(p)));
    });
    await test('B1: a boot id that cannot be read is stored as null; without ctx.bootId it is read from /proc', async () => {
        const { p, ctx } = await setup(HU_OK);
        ctx.bootId = () => { throw new Error('no /proc'); };
        ok((await jobs.code(ctx, 0x63, HU_ON)).pending);
        eq(JSON.parse(fs.readFileSync(pendFile(p))).boot_id, null);
        fs.unlinkSync(pendFile(p));
        delete ctx.bootId;
        let want = null;
        try { want = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null; } catch (e) { want = null; }
        ok((await jobs.code(ctx, 0x63, HU_ON)).pending);
        eq(JSON.parse(fs.readFileSync(pendFile(p))).boot_id, want);
    });
    await test('B1: while pending_verify.json exists, code and restore of the head unit and restore all are refused before any request', async () => {
        const { p, car, ctx } = await setup(HU_OK);
        fs.writeFileSync(pendFile(p), JSON.stringify({ addr: 0x63, at: 'x', boot_id: 'boot-0', verify: { kind: 'code', changes: [] } }));
        const want = 'a check of the head unit is pending (it runs after its reboot); nothing was written';
        const runs = [() => jobs.code(ctx, 0x63, HU_ON), () => jobs.restore(ctx, 0x63, backup.baselineOf(p, VIN, 0x63)),
            () => jobs.restoreAll(ctx, { critical_confirmed: true })];
        for (const run of runs) {
            const err = await fails(run);
            eq(err && err.message, want);
        }
        eq(car.log, []);
        ok(fs.existsSync(pendFile(p)));
        ok((await jobs.code(ctx, 0x40, OFF)).ok, 'other modules are not held up');
    });
    await test('B4: restore all stops between modules once the service is stopping; the head unit is never restored after a stop', async () => {
        const { p, mods, car, ctx } = await setup(HU_OK);
        await jobs.code(ctx, 0x40, OFF);
        await jobs.code(ctx, 0x63, HU_ON);
        fs.unlinkSync(pendFile(p));
        let stopping = false;
        ctx.stopping = () => stopping;
        wrapSend(ctx, (a, sid, d, o, go) => { if (a === 0x40 && sid === 0x11) stopping = true; return go(); });   // the stop comes during the BDC restore
        car.log.length = 0;
        const r = await jobs.restoreAll(ctx, {});
        eq(r.ok, false);
        eq(r.results, [{ addr: 0x40, ok: true, message: 'restored to baseline' }, { addr: 0x63, ok: false, message: 'not restored: the service was stopping' }]);
        ok(!car.log.some((l) => /^63 /.test(l)), car.log.join(' | '));
        eq(mods[0x63].pages['3000'][0], 0xdc);
        ok(!fs.existsSync(pendFile(p)));
    });
    await test('B6: a failure on a module the refresh could not read says "scan first, then restore it from"; that restore says scan first', async () => {
        const { p, mods, car, ctx } = await setup();
        mods[0x40].failWriteDid = '3070';   // the coding fails, and so does putting it back
        let wrote = false;
        wrapSend(ctx, (a, sid, d, o, go) => {   // once written, 3510 cannot be read: the refresh fails
            if (a === 0x40 && sid === 0x2e) wrote = true;
            return wrote && a === 0x40 && sid === 0x22 && isDid(d, '3510') ? Promise.resolve(null) : go();
        });
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === false && /failed too \(.*\): the module may be left incomplete, scan first, then restore it from \S*pre-write\S* in Backups$/.test(err.message), err && err.message);
        eq(stateOf(p, 0x40).state, 'unknown');
        const pre = /restore it from (\S+) in Backups$/.exec(err.message)[1];
        car.log.length = 0;
        const err2 = await fails(() => jobs.restore(ctx, 0x40, pre));
        ok(err2 && /^BDC_BODY3 cannot be restored: not re-read after code: .*: scan first; nothing was written$/.test(err2.message), err2 && err2.message);
        eq(car.log, []);
    });
    await test('B7: a VIN read that is not 17 characters is replaced by the known VIN, so the baseline recovers the CAFD list', async () => {
        const { p, fx, mods, ctx } = await setup();
        delete ctx.vin;   // the runner's ctx has no VIN
        const base = backup.baselineOf(p, VIN, 0x40);
        const orig = backup.pagesOf(backup.load(p, base));
        const undo = wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x22 && isDid(d, 'F190') ? Promise.resolve(Buffer.from([0x62, 0xf1, 0x90])) : go()));
        mods[0x40].failWriteDid = '3070';   // the coding fails and so does putting it back: the CAF_IDs stay erased
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === false, err && err.message);
        const st = stateOf(p, 0x40);
        eq([st.vin, st.state, st.cafds.length], [VIN, 'invalid', 2]);
        mods[0x40].failWriteDid = null;
        ok((await jobs.restore(ctx, 0x40, base)).ok);
        ok(samePages(mods[0x40].pages, orig));
        ok(sigsOk(mods, fx.keys));
        undo();
        wrapSend(ctx, (a, sid, d, o, go) => (a === 0x40 && sid === 0x22 && isDid(d, 'F190') ? Promise.resolve(Buffer.from('62f190' + Buffer.from('WBA123').toString('hex'), 'hex')) : go()));
        eq((await discovery.inspect(Object.assign({}, ctx, { vin: VIN }), 0x40, null)).vin, VIN);
        eq((await discovery.inspect(ctx, 0x40, null)).vin, null);
    });
    await test('B8: a field of a datagroup that is not USER is refused before any request', async () => {
        const { p, car, ctx } = await setup();
        addField(ctx, p, '000044ED', '008_034_241', '3517', { start: 0, end: 0, mask: 0xff });   // CAF_ID: overwritten by the signing
        const err = await fails(() => jobs.code(ctx, 0x40, [{ did: '3517', start: 0, end: 0, mask: 0xff, hex: '05' }]));
        ok(err && /3517 0-0\/255/.test(err.message) && /nothing was written$/.test(err.message), err && err.message);
        eq(car.log, []);
    });
    await test('B9: a state file without addr: the job uses the address it was asked for', async () => {
        const { p, fx, mods, ctx } = await setup();
        const noAddr = () => { const st = stateOf(p, 0x40); delete st.addr; fs.writeFileSync(stateFile(p, 0x40), JSON.stringify(st)); };
        noAddr();
        const r = await jobs.code(ctx, 0x40, OFF);
        eq([r.ok, r.module.state, r.module.addr], [true, 'confirmed', 0x40]);
        noAddr();
        failFirstWrite(ctx, mods, 0x40, '3070');
        const err = await fails(() => jobs.code(ctx, 0x40, [{ did: '3510', start: 11, end: 11, mask: 0x20, hex: '01' }]));
        ok(err && !(err instanceof TypeError) && err.restored === true, err && err.message);
        eq(mods[0x40].pages['3510'][11], 0x9b);
        ok(sigsOk(mods, fx.keys));
    });
    await test('B10: after the automatic restore and its restart the module is read back; a bad signature then is reported', async () => {
        const { fx, mods, ctx } = await setup();
        flipSignedAfterReset(ctx, mods, fx.keys);
        let resets = 0;
        wrapSend(ctx, (a, sid, d, o, go) => {   // after the second restart, 3518 reads back spoiled
            if (a === 0x40 && sid === 0x11) resets++;
            const r = go();
            if (resets < 2 || a !== 0x40 || sid !== 0x22 || !isDid(d, '3518')) return r;
            return r.then((u) => { if (!u) return u; const v = Buffer.from(u); v[10] ^= 0xff; return v; });
        });
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        ok(err && err.restored === true && /restored and restarted, but the check after that restart failed \(cafd_000044ed\.caf\.008_034_241: a signature or CAF_ID is wrong\)/.test(err.message), err && err.message);
        ok(!/is active/.test(err.message), err.message);
        eq(mods[0x40].resets, 2);
    });
    await test('B11: the put-back after a failed check after the reboot reads the live SVK first; changed software is not written', async () => {
        const { fx, mods, car, ctx, reboot } = await setup(HU_OK);
        await jobs.code(ctx, 0x63, HU_ON);
        reboot();
        mods[0x63].pages['3000'][0] &= ~4;
        resignHu(mods, fx.keys);
        wrapSend(ctx, svkPlusErased(0x63));
        car.log.length = 0;
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && v.restored === false, v && v.message);
        ok(/^HU_MGU: after the reboot 3000 0-0\/4 reads 00, not 01; it was not put back \(HU_MGU: the module's software changed since the check was saved\)/.test(v.message), v.message);
        ok(car.log.indexOf('63 22f101') >= 0, car.log.join(' | '));
        eq(writes(car.log, '63'), []);
    });
    await test('B12: restore all fails a module that car.json says is invalid, also without a state file', async () => {
        const { p, ctx } = await setup();
        const cf = path.join(p.state, 'car.json');
        const cj = JSON.parse(fs.readFileSync(cf));
        cj.modules.push({ addr: 0x29, name: 'DSC', state: 'invalid', critical: false });
        fs.writeFileSync(cf, JSON.stringify(cj));
        ok(!fs.existsSync(stateFile(p, 0x29)));
        const r = await jobs.restoreAll(ctx, {});
        eq(r.ok, false);
        eq(r.results.filter((x) => x.addr === 0x29), [{ addr: 0x29, ok: false, message: 'invalid and no baseline to restore' }]);
    });
    await test('B13: after a head-unit restore, pages that differ are reported; bad signatures are put back from pre', async () => {
        const { p, fx, mods, car, ctx, reboot } = await setup(HU_OK);
        const base = backup.baselineOf(p, VIN, 0x63);
        ok((await jobs.restore(ctx, 0x63, base)).pending);
        reboot();
        mods[0x63].pages['3000'][5] ^= 1;
        resignHu(mods, fx.keys);
        car.log.length = 0;
        let v = await jobs.verifyPending(ctx);
        eq(v, { ok: false, message: 'HU_MGU: after the reboot 3000 differs from the backup' });
        eq(writes(car.log, '63'), []);
        ok(!fs.existsSync(pendFile(p)));
        ok((await jobs.restore(ctx, 0x63, base)).pending);
        reboot();
        mods[0x63].pages['3016'][20] ^= 0xff;   // the signature does not verify
        car.log.length = 0;
        v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && v.restored === true && /a signature or CAF_ID is wrong; the module was restored from \S*pre-write/.test(v.message), v && v.message);
        ok(writes(car.log, '63').some((l) => /^63 2e/.test(l)));
    });
    await test('B14: a failed check after the reboot with an unusable pre falls back to the baseline', async () => {
        const { p, fx, mods, ctx, reboot } = await setup(HU_OK);
        const base = backup.baselineOf(p, VIN, 0x63);
        const orig = backup.pagesOf(backup.load(p, base));
        await jobs.code(ctx, 0x63, HU_ON);
        const pre = JSON.parse(fs.readFileSync(pendFile(p))).verify.pre;
        const f = path.join(p.backups, pre);
        const b = JSON.parse(fs.readFileSync(f));
        b.cafds[0].pages['3016'] = '00'.repeat(132);   // the pre-write backup is not signed
        fs.writeFileSync(f, JSON.stringify(b));
        reboot();
        mods[0x63].pages['3000'][0] &= ~4;
        resignHu(mods, fx.keys);
        const v = await jobs.verifyPending(ctx);
        ok(v && v.ok === false && v.restored === true && v.message.indexOf('restored from ' + base + ' (its baseline') > 0, v && v.message);
        ok(samePages(mods[0x63].pages, orig));
    });
    await test('B14: a head-unit restore checked without a usable key: pages that differ are reported, nothing is written', async () => {
        const { p, mods, car, ctx, reboot } = await setup(HU_OK);
        ok((await jobs.restore(ctx, 0x63, backup.baselineOf(p, VIN, 0x63))).pending);
        reboot();
        const k0 = ctx.db.key;
        ctx.db.key = (b) => (b === '00003F36' ? null : k0.call(ctx.db, b));
        mods[0x63].pages['3000'][5] ^= 1;
        car.log.length = 0;
        const v = await jobs.verifyPending(ctx);
        eq(v, { ok: false, message: 'HU_MGU: after the reboot 3000 differs from the backup' });
        eq(writes(car.log, '63'), []);
    });
    await test('B14: the check after the reboot cannot run without a layout; the file stays, nothing is sent, no retry', async () => {
        const { p, car, ctx } = await setup(HU_OK);
        fs.writeFileSync(pendFile(p), JSON.stringify({ addr: 0x63, at: 'x', verify: { kind: 'code', changes: [], cafds: [{ id: '00003E52', version: '999_999_999' }] } }));
        const err = await fails(() => jobs.verifyPending(ctx));
        ok(err && /^HU_MGU: the check after the reboot cannot run: no layout for a CAFD version; it is checked again at the next start of the service \(restart the head unit\)$/.test(err.message), err && err.message);
        ok(!err.retry);
        ok(fs.existsSync(pendFile(p)));
        eq(car.log, []);
    });
    await test('B14: the head unit refuses the 10 03 before its 11 01: it did not restart, the file goes, nothing more is sent', async () => {
        const { p, mods, ctx } = await setup(HU_OK);
        const sent = [];
        let checked = false;
        wrapSend(ctx, (a, sid, d, o, go) => {
            sent.push(a.toString(16) + ' ' + sid.toString(16));
            if (a === 0x63 && sid === 0x31) checked = true;
            return checked && a === 0x63 && sid === 0x10 && d[0] === 0x03 ? Promise.resolve(Buffer.from([0x7f, 0x10, 0x22])) : go();
        });
        const err = await fails(() => jobs.code(ctx, 0x63, HU_ON));
        ok(err && /written and accepted by the module's check/.test(err.message) && /the head unit did not restart \(ECUReset refused \(7F 11 7F\)\)/.test(err.message), err && err.message);
        ok(!fs.existsSync(pendFile(p)));
        eq(sent.slice(sent.indexOf('63 11') + 1).filter((l) => /^63 /.test(l)), []);
        eq(mods[0x63].resets, undefined);
    });
    /* Final fix 2 (final review). */
    const carJson = (p) => JSON.parse(fs.readFileSync(path.join(p.state, 'car.json')));
    const entry = (p, addr) => carJson(p).modules.filter((k) => k.addr === addr)[0];
    await test('F3: a module signed with md5 while the key says sha256 is coded and restored with md5; the module\'s check passes', async () => {
        const { p, mods, car, ctx } = await setup({ bdcSign: key('bdcNcd', 'md5') });
        eq([stateOf(p, 0x40).state, stateOf(p, 0x40).digest], ['ready', 'md5']);
        const lines = [];
        ctx.log = (l) => lines.push(l);
        const r = await jobs.code(ctx, 0x40, OFF);
        ok(r.ok, r.message);
        eq([r.module.state, r.module.digest], ['confirmed', 'md5']);
        eq(mods[0x40].pages['3510'][11], 0x9b);
        ok(lines.indexOf('signing with digest md5') >= 0, lines.join(' | '));
        ok(lines.indexOf('<- 71 01 0F 01 00') >= 0, 'the fake car\'s 31 01 0F 01 passed with md5');
        lines.length = 0;
        const r2 = await jobs.restore(ctx, 0x40, backup.baselineOf(p, VIN, 0x40));
        ok(r2.ok, r2.message);
        eq(mods[0x40].pages['3510'][11], 0xbb);
        ok(lines.indexOf('checking signatures with digest md5') >= 0, lines.join(' | '));
        ok(lines.indexOf('<- 71 01 0F 01 00') >= 0);
        ok(car.log.filter((l) => /^40 31010f01/.test(l)).length === 2);
    });
    await test('F3: a read-only module (another key) is baselined, cannot be coded, and restore all skips it without a request', async () => {
        const { p, mods, car, ctx } = await setup({ bdcSign: key('other') });
        eq([stateOf(p, 0x40).state, stateOf(p, 0x40).reason], ['read_only', 'the database key does not reproduce its signature']);
        ok(backup.baselineOf(p, VIN, 0x40), 'baselined like any readable module');
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        eq(err && err.message, 'BDC_BODY3 cannot be coded: the database key does not reproduce its signature; nothing was written');
        mods[0x40].pages['3510'][11] ^= 0x20;   // it differs from its baseline: still not touched
        const r = await jobs.restoreAll(ctx, { critical_confirmed: true });
        eq(r, { ok: true, results: [{ addr: 0x40, ok: true, message: 'read only: skipped' }] });
        eq(car.log.filter((l) => /^40 /.test(l)), []);
    });
    /* I1 (final fix 3): a write that stops after the last CAFD's CAF_ID and before its SIGNATURE (the module erased every
     * signature at the first 2E) leaves every CAF_ID intact and that SIGNATURE 00. Here 3456 is refused at every try, so
     * the put-back stops at the same write. */
    async function stoppedBeforeLastSig(o) {
        const s = await setup(o);
        const lines = [];
        s.ctx.log = (l) => lines.push(l);
        s.mods[0x40].failWriteDid = '3456';
        const err = await fails(() => jobs.code(s.ctx, 0x40, OFF));
        s.mods[0x40].failWriteDid = null;
        ok(err && err.restored === false, err && err.message);
        const pg = s.mods[0x40].pages;
        ok(pg['3517'].equals(svkLib.cafIdFor('000044ED', '008_034_241')) && pg['3455'].equals(svkLib.cafIdFor('00007083', '032_142_002')) &&
            pg['3456'].equals(Buffer.alloc(132)), 'every CAF_ID intact, the last SIGNATURE 00');
        lines.length = 0;
        s.car.log.length = 0;
        return Object.assign(s, { err, lines });
    }
    await test('I1: a write stopped before the last SIGNATURE leaves the module invalid; the restore its message names passes the module\'s check', async () => {
        const { p, fx, mods, ctx, err, lines } = await stoppedBeforeLastSig();
        const named = /restore it from (\S+) in Backups/.exec(err.message);
        ok(named && /-pre-write\.json$/.test(named[1]), err.message);
        eq([stateOf(p, 0x40).state, stateOf(p, 0x40).reason], ['invalid', 'SIGNATURE erased (coding left incomplete)']);
        eq(entry(p, 0x40).state, 'invalid');
        eq(backup.list(p).filter((b) => b.addr === 0x40 && b.kind === 'baseline').length, 1);
        const r = await jobs.restore(ctx, 0x40, named[1]);
        ok(r.ok, r.message);
        ok(lines.indexOf('<- 71 01 0F 01 00') >= 0, lines.join(' | '));
        ok(sigsOk(mods, fx.keys));
        eq(mods[0x40].cps.toString('latin1'), '0TEST01');
        eq(r.module.state, 'confirmed');
    });
    await test('I1: after that stop, a restore from the baseline passes the module\'s check', async () => {
        const { p, fx, mods, ctx, lines } = await stoppedBeforeLastSig();
        const base = backup.baselineOf(p, VIN, 0x40);
        const orig = backup.pagesOf(backup.load(p, base));
        const r = await jobs.restore(ctx, 0x40, base);
        ok(r.ok, r.message);
        ok(lines.indexOf('<- 71 01 0F 01 00') >= 0, lines.join(' | '));
        ok(samePages(mods[0x40].pages, orig), 'pages are the baseline');
        ok(sigsOk(mods, fx.keys));
    });
    await test('I1: after that stop, restore all restores the module from its baseline; it is not skipped as read only', async () => {
        const { p, fx, mods, ctx } = await stoppedBeforeLastSig();
        const orig = backup.pagesOf(backup.load(p, backup.baselineOf(p, VIN, 0x40)));
        const r = await jobs.restoreAll(ctx, { critical_confirmed: true });
        eq(r, { ok: true, results: [{ addr: 0x40, ok: true, message: 'restored to baseline' }] });
        ok(samePages(mods[0x40].pages, orig), 'pages are the baseline');
        ok(sigsOk(mods, fx.keys));
    });
    await test('I1: a module signed with md5 and stopped the same way is restored with md5, the digest of its baseline', async () => {
        const { p, mods, ctx, err, lines } = await stoppedBeforeLastSig({ bdcSign: key('bdcNcd', 'md5') });
        eq([stateOf(p, 0x40).state, stateOf(p, 0x40).digest], ['invalid', 'md5']);
        const r = await jobs.restore(ctx, 0x40, /restore it from (\S+) in Backups/.exec(err.message)[1]);
        ok(r.ok, r.message);
        ok(lines.indexOf('checking signatures with digest md5') >= 0 && lines.indexOf('<- 71 01 0F 01 00') >= 0, lines.join(' | '));
        eq(mods[0x40].pages['3510'][11], 0xbb);
    });
    await test('I1: code on a module whose last SIGNATURE is erased rewrites it whole; it becomes valid', async () => {
        const { fx, mods, ctx } = await setup();
        mods[0x40].pages['3456'] = Buffer.alloc(132);
        eq((await discovery.inspect(ctx, 0x40, null)).state, 'invalid');
        const r = await jobs.code(ctx, 0x40, OFF);
        ok(r.ok, r.message);
        eq(mods[0x40].pages['3510'][11], 0x9b);
        ok(sigsOk(mods, fx.keys));
    });
    await test('F4: a job updates its module in car.json (state, name, critical); a refused head unit says refused', async () => {
        const { p, ctx } = await setup();
        const before = carJson(p);
        eq(entry(p, 0x63), { addr: 0x63, name: 'HU_MGU', state: 'ready', critical: false });
        await fails(() => jobs.code(ctx, 0x63, HU_ON));
        eq(entry(p, 0x63), { addr: 0x63, name: 'HU_MGU', state: 'refused', critical: false });
        await jobs.code(ctx, 0x40, OFF);
        const after = carJson(p);
        eq(entry(p, 0x40), { addr: 0x40, name: 'BDC_BODY3', state: 'confirmed', critical: false });
        eq([after.vin, after.scanned_utc, after.modules.map((k) => k.addr)], [before.vin, before.scanned_utc, before.modules.map((k) => k.addr)]);
        eq(fs.readdirSync(p.state).filter((f) => /\.tmp$/.test(f)), []);
    });
    await test('F4: a module that cannot be re-read after a job is unknown in car.json too', async () => {
        const { p, ctx } = await setup();
        ctx.db = Object.assign(Object.create(ctx.db), { moduleName() { throw new Error('boom'); } });
        await jobs.code(ctx, 0x40, OFF).catch(() => null);
        eq(entry(p, 0x40), { addr: 0x40, name: 'BDC_BODY3', state: 'unknown', critical: false });
    });
    const answersVin = (addr, v) => (a, sid, d, o, go) => (a === addr && sid === 0x22 && isDid(d, 'F190')
        ? Promise.resolve(v === null ? null : Buffer.concat([Buffer.from([0x62, 0xf1, 0x90]), Buffer.from(v, 'latin1')])) : go());
    await test('F13: code and restore read the VIN with the SVK; another 17-character VIN is refused before any session change', async () => {
        const { p, car, ctx } = await setup();
        const lines = [];
        ctx.log = (l) => lines.push(l);
        const vinOf = answersVin(0x40, 'WBAOTHERVIN000001');
        let asked = 0;
        wrapSend(ctx, (a, sid, d, o, go) => { if (a === 0x40 && sid === 0x22 && isDid(d, 'F190')) asked++; return vinOf(a, sid, d, o, go); });
        const n = backup.list(p).length;
        for (const run of [() => jobs.code(ctx, 0x40, OFF), () => jobs.restore(ctx, 0x40, backup.baselineOf(p, VIN, 0x40))]) {
            const err = await fails(run);
            eq(err && err.message, 'BDC_BODY3: the module answers VIN WBAOTHERVIN000001, not WBATESTVIN0TEST01; scan first; nothing was written');
        }
        eq(sessionReqs(car.log), []);
        eq(asked, 2, 'read live by both jobs');
        eq(backup.list(p).length, n, 'no pre-write backup under the wrong car');
        ok(lines.filter((l) => l === 'the module answers VIN WBAOTHERVIN000001').length === 2, lines.join(' | '));
    });
    await test('F13: an unanswered or short VIN read does not refuse; it is logged', async () => {
        for (const v of [null, 'WBA123']) {
            const { ctx } = await setup();
            const lines = [];
            ctx.log = (l) => lines.push(l);
            wrapSend(ctx, answersVin(0x40, v));
            ok((await jobs.code(ctx, 0x40, OFF)).ok);
            ok(lines.some((l) => /^the VIN \(22 F1 90\) .*: not compared$/.test(l)), lines.join(' | '));
        }
        const { ctx } = await setup();
        const lines = [];
        ctx.log = (l) => lines.push(l);
        ok((await jobs.code(ctx, 0x40, OFF)).ok);
        ok(lines.indexOf('the module answers VIN ' + VIN) >= 0);
    });
    await test('F13: code refuses a module whose VIN is not the car\'s in car.json, before any request', async () => {
        const { p, car, ctx } = await setup();
        fs.writeFileSync(path.join(p.state, 'car.json'), JSON.stringify(Object.assign(carJson(p), { vin: 'WBAOTHERVIN000001' })));
        const err = await fails(() => jobs.code(ctx, 0x40, OFF));
        eq(err && err.message, 'BDC_BODY3: the module\'s VIN WBATESTVIN0TEST01 is not the car\'s (WBAOTHERVIN000001): scan first; nothing was written');
        eq(car.log, []);
    });
    await test('G1: a boot id of null, stored or now, is unknown: the check runs instead of waiting', async () => {
        for (const ids of [[null, null], [null, 'boot-1'], ['boot-1', null]]) {
            const { p, car, ctx } = await setup(HU_OK);
            ok((await jobs.code(ctx, 0x63, HU_ON)).pending);
            const pend = JSON.parse(fs.readFileSync(pendFile(p)));
            fs.writeFileSync(pendFile(p), JSON.stringify(Object.assign(pend, { boot_id: ids[0] })));
            ctx.bootId = () => ids[1];
            car.log.length = 0;
            eq(await jobs.verifyPending(ctx), { ok: true, message: 'verified after the reboot' }, JSON.stringify(ids));
            ok(car.log.some((l) => /^63 22/.test(l)));
            ok(!fs.existsSync(pendFile(p)));
        }
    });
    await test('G2: after a reboot, a check that cannot run (no state, no layout, no key) drops the file, says so, and unblocks the head unit', async () => {
        const PEND = 'a check of the head unit is pending (it runs after its reboot); nothing was written';
        const cases = [
            ['the module 63 is not known', (x) => fs.unlinkSync(stateFile(x.p, 0x63))],
            ['HU_MGU: no layout for a CAFD version', (x) => {
                const pend = JSON.parse(fs.readFileSync(pendFile(x.p)));
                pend.verify.cafds = [{ id: '00003E52', version: '999_999_999' }];
                fs.writeFileSync(pendFile(x.p), JSON.stringify(pend));
            }],
            ['HU_MGU: no usable key for BTLD 00003F36', (x) => { x.ctx.db.key = () => null; }]
        ];
        for (const c of cases) {
            const x = await setup(HU_OK);
            ok((await jobs.code(x.ctx, 0x63, HU_ON)).pending);
            x.reboot();
            c[1](x);
            x.car.log.length = 0;
            const err = await fails(() => jobs.verifyPending(x.ctx));
            eq(err && err.message, 'the check after the reboot could not run: ' + c[0] + '; the head unit was not checked');
            ok(!err.retry, 'not worth a retry');
            ok(!fs.existsSync(pendFile(x.p)), 'the file is gone');
            eq(x.car.log, []);
            const again = await fails(() => jobs.code(x.ctx, 0x63, HU_ON));
            ok(!again || again.message !== PEND, 'head-unit jobs are no longer held up: ' + (again && again.message));
        }
    });
    await test('G3: waitingForReboot answers from the pending file and the boot id alone', async () => {
        const { p, ctx } = await setup(HU_OK);
        eq(jobs.waitingForReboot({ p, bootId: () => 'boot-1' }), null);
        ok((await jobs.code(ctx, 0x63, HU_ON)).pending);
        eq(jobs.waitingForReboot({ p, bootId: () => 'boot-1' }), { ok: false, waiting: true, message: 'the head unit has not restarted yet; the check runs after its reboot' });
        eq(jobs.waitingForReboot({ p, bootId: () => 'boot-2' }), null);
        eq(jobs.waitingForReboot({ p, bootId: () => null }), null);
    });
    done();
})();
