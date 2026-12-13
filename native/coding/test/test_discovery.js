// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { makeDb } = require('./fixture_db.js');
const { createCar } = require('./fake_car.js');
const { createTransport } = require('../transport.js');
const { paths } = require('../paths.js');
const { openDb } = require('../db.js');
const discovery = require('../discovery.js');
const backup = require('../backup.js');
const { key } = require('./fixed_keys.js');
const zlib = require('zlib');

function setup(carOpts, tunnelOpts, edit) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-root-'));
    const p = paths({ CODING_ROOT: root, CODING_RUN: path.join(root, 'run'), CODING_LOCK: path.join(root, 'lock') });
    const fx = makeDb(p.db);
    const mods = fx.car(carOpts);
    if (edit) edit(mods);
    const car = createCar(mods, tunnelOpts);
    const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0, replyMs: 40 });
    return { p, car, ctx: { t, db: openDb(p.db), p, log: () => {}, now: () => new Date(Date.UTC(2026, 11, 12, 11, 0, 0)) } };
}

(async () => {
    await test('the scan asks 0xDF once, then reads each module heard and each known address that was not', async () => {
        const { car, ctx } = setup();
        const found = await discovery.scan(ctx.t, { known: [0x12, 0x40] });
        eq(found.map((f) => [f.addr, !!f.svk]), [[0x29, true], [0x40, true], [0x63, true]]);
        eq(car.log, ['df 22f150', '12 22f101', '29 22f101', '40 22f101', '63 22f101']);
    });
    await test('no functional answer (an older head unit): every address from..to is asked in turn', async () => {
        const { car, ctx } = setup(null, { functional: false });
        const found = await discovery.scan(ctx.t, { from: 0x3e, to: 0x41 });
        eq(found.map((f) => f.addr), [0x40]);
        eq(car.log, ['df 22f150', '3e 22f101', '3f 22f101', '40 22f101', '41 22f101']);
    });
    await test('a module heard at 0xDF that misses its SVK read is still inspected', async () => {
        const { ctx } = setup();
        const t = ctx.t, send = t.send.bind(t);
        let missed = false;   /* the first SVK read of 0x29 goes unanswered */
        const lossy = Object.assign(Object.create(t), {
            send: (a, sid, d, o) => (a === 0x29 && d[1] === 0x01 && !missed ? (missed = true, Promise.resolve(null)) : send(a, sid, d, o)) });
        const found = await discovery.scan(lossy, {});
        eq(found.map((f) => [f.addr, !!f.svk]), [[0x29, false], [0x40, true], [0x63, true]]);
    });
    await test('a module that answers F190 with nothing, below the BDC, gets its baseline with the BDC\'s VIN', async () => {
        const { p, ctx } = setup(null, null, (mods) => {
            mods[0x01] = Object.assign({}, mods[0x63], { vin: Buffer.alloc(0), refuse: false });
            delete mods[0x63];
        });
        const r = await discovery.discover(ctx, { full: true });
        eq(r.modules.map((m) => [m.addr, m.state]), [[0x01, 'ready'], [0x29, 'unknown'], [0x40, 'ready']]);
        eq(r.modules[0].vin, 'WBATESTVIN0TEST01');
        eq(backup.list(p).map((b) => [b.addr, b.kind]), [[0x01, 'baseline'], [0x40, 'baseline']]);
    });
    await test('full scan finds 0x29, 0x40, 0x63 and classifies them; reads only', async () => {
        const { p, car, ctx } = setup();
        const r = await discovery.discover(ctx, { full: true, from: 0x20, to: 0x70, timeoutMs: 20 });
        eq(r.vin, 'WBATESTVIN0TEST01');
        eq(r.modules.map((m) => [m.addr, m.name, m.state, m.critical]),
            [[0x29, 'DSC', 'unknown', true], [0x40, 'BDC_BODY3', 'ready', false], [0x63, 'HU_MGU', 'ready', false]]);
        ok(car.log.every((l) => / (22)/.test(l)), 'only 22 requests');
        ok(car.log.length > 0 && !car.log.some((l) => ['10', '27', '2e', '31', '11'].indexOf(l.split(' ')[1].slice(0, 2).toLowerCase()) >= 0), 'no 10/27/2E/31/11 request');
        const car_ = JSON.parse(fs.readFileSync(path.join(p.state, 'car.json')));
        eq(car_.modules.length, 3);
        const bdc = JSON.parse(fs.readFileSync(path.join(p.state, '40.json')));
        eq(bdc.view.features.map((f) => f.id), ['comfort_close_key']);
        eq(bdc.cps, Buffer.from('0TEST01', 'latin1').toString('hex'));
    });
    await test('baselines are written once for modules with layouts', async () => {
        const { p, ctx } = setup();
        await discovery.discover(ctx, { full: true, from: 0x20, to: 0x70, timeoutMs: 20 });
        await discovery.discover(ctx, { full: false });
        const b = backup.list(p);
        eq(b.map((x) => [x.addr, x.kind]), [[0x40, 'baseline'], [0x63, 'baseline']]);
    });
    await test('erased CAF_IDs make the module invalid, and an invalid module gets no baseline', async () => {
        const { p, ctx } = setup({ bdcErased: true });
        const m = await discovery.inspect(ctx, 0x40, null);
        eq(m.state, 'invalid');
        ok(/erased/.test(m.reason), m.reason);
        eq(backup.list(p).length, 0);
    });
    await test('one erased CAF_ID among surviving ones, no baseline: invalid, no baseline', async () => {
        const { p, car, ctx } = setup();
        car.modules[0x40].pages['3455'] = Buffer.from('05ffffffffffffff', 'hex');
        car.modules[0x40].pages['3456'] = Buffer.alloc(132);
        const m = await discovery.inspect(ctx, 0x40, null);
        eq(m.state, 'invalid');
        ok(/erased/.test(m.reason) && /baseline/.test(m.reason), m.reason);
        eq(backup.list(p).length, 0);
    });
    await test('erased with a baseline: invalid, cafds from the baseline, still one baseline', async () => {
        const { p, car, ctx } = setup();
        const h = await discovery.inspect(ctx, 0x40, null);
        eq(h.state, 'ready');
        eq(backup.list(p).length, 1);
        const pg = car.modules[0x40].pages;
        pg['3517'] = Buffer.from('05ffffffffffffff', 'hex'); pg['3455'] = Buffer.from('05ffffffffffffff', 'hex');
        pg['3518'] = Buffer.alloc(132); pg['3456'] = Buffer.alloc(132);
        const m = await discovery.inspect(ctx, 0x40, null);
        eq(m.state, 'invalid');
        ok(/erased/.test(m.reason), m.reason);
        eq(m.cafds.length, 2);
        eq(backup.list(p).length, 1);
    });
    await test('an inspect failure leaves a fresh unknown state file', async () => {
        const { p, ctx } = setup();
        await discovery.discover(ctx, { full: true, from: 0x3f, to: 0x41, timeoutMs: 20 });
        const f = path.join(p.state, '40.json');
        eq(JSON.parse(fs.readFileSync(f)).state, 'ready');
        ctx.db = Object.assign(Object.create(ctx.db), { moduleName() { throw new Error('boom'); } });
        await discovery.discover(ctx, { full: false });
        const s = JSON.parse(fs.readFileSync(f));
        eq(s.state, 'unknown');
        eq(s.reason, 'boom');
        eq(s.addr, 0x40);
        eq(s.name, null);
        eq(s.critical, true);
        eq(s.updated, '2026-12-12T11:00:00.000Z');
    });
    await test('learned refused and confirmed states', async () => {
        const { p, ctx } = setup();
        discovery.learn(p, 0x63, { refused: { reason: 'coding session not answered', at: 'x' } });
        discovery.learn(p, 0x40, { confirmed: 'x' });
        const r = await discovery.discover(ctx, { full: true, from: 0x3f, to: 0x64, timeoutMs: 20 });
        eq(r.modules.map((m) => [m.addr, m.state]), [[0x40, 'confirmed'], [0x63, 'refused']]);
    });
    /* F3: Invalid means only "a CAF_ID is erased"; a readable module whose signature the database key does not reproduce
     * is read only, and baselined like any readable module. */
    function keyFor(ctx, btld, k) {   // the database key of one BTLD, replaced in this test only
        const k0 = ctx.db.key;
        ctx.db.key = (b) => (String(b).toUpperCase() === btld ? k : k0.call(ctx.db, b));
    }
    await test('F3: a signature from another key: read only, why, baselined, readable', async () => {
        const { p, car, ctx } = setup({ bdcSign: key('other') });
        const m = await discovery.inspect(ctx, 0x40, null);
        eq([m.state, m.reason, m.digest], ['read_only', 'the database key does not reproduce its signature', null]);
        ok(m.view && m.view.features.length === 1, 'features and expert stay readable');
        eq(backup.list(p).map((b) => [b.addr, b.kind]), [[0x40, 'baseline']]);
        ok(car.log.every((l) => / 22/.test(l)), 'reads only');
    });
    await test('F3: no NCD key for the BTLD: read only, why, baselined', async () => {
        const { p, ctx } = setup();
        keyFor(ctx, '00005F9E', { ncd: null, l3: key('bdcL3') });
        const m = await discovery.inspect(ctx, 0x40, null);
        eq([m.state, m.reason], ['read_only', 'no NCD key for BTLD 00005F9E']);
        eq(backup.list(p).map((b) => [b.addr, b.kind]), [[0x40, 'baseline']]);
    });
    await test('F3: a SIGNATURE too small for the database key: read only, why', async () => {
        const { p, car, ctx } = setup();
        const f = path.join(p.db, 'cafd', '000044ED', '008_034_241.json.gz');
        const lay = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'));
        lay.datagroups.filter((g) => g.name === 'SIGNATURE')[0].length = 16;
        fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(lay)));
        ctx.db = openDb(p.db);
        car.modules[0x40].pages['3518'] = Buffer.alloc(16, 0x5a);
        const m = await discovery.inspect(ctx, 0x40, null);
        eq([m.state, m.reason], ['read_only', 'a SIGNATURE of 16 bytes, which the database key (132 bytes) does not fit']);
        eq(backup.list(p).map((b) => [b.addr, b.kind]), [[0x40, 'baseline']]);
    });
    await test('F3: signed with md5 while the key says sha256: writable, the state records md5', async () => {
        const { ctx } = setup({ bdcSign: key('bdcNcd', 'md5') });
        const m = await discovery.inspect(ctx, 0x40, null);
        eq([m.state, m.reason, m.digest], ['ready', null, 'md5']);
        ok(m.analysis.every((a) => a.sigOk && a.cafOk), 'every CAFD verifies with md5');
    });
    await test('F3: the key\'s own digest is tried first and recorded; a key that says md5 still finds sha256', async () => {
        const { ctx } = setup();
        eq((await discovery.inspect(ctx, 0x40, null)).digest, 'sha256');
        keyFor(ctx, '00005F9E', { ncd: key('bdcNcd', 'md5'), l3: key('bdcL3') });
        const m = await discovery.inspect(ctx, 0x40, null);
        eq([m.state, m.digest], ['ready', 'sha256']);
    });
    await test('F3: an erased CAF_ID is still invalid; its digest comes from the baseline', async () => {
        const { p, car, ctx } = setup({ bdcSign: key('bdcNcd', 'md5') });
        eq((await discovery.inspect(ctx, 0x40, null)).digest, 'md5');
        const pg = car.modules[0x40].pages;
        pg['3517'] = Buffer.from('05ffffffffffffff', 'hex'); pg['3455'] = Buffer.from('05ffffffffffffff', 'hex');
        pg['3518'] = Buffer.alloc(132); pg['3456'] = Buffer.alloc(132);
        const m = await discovery.inspect(ctx, 0x40, null);
        eq([m.state, m.digest], ['invalid', 'md5']);
        eq(backup.list(p).length, 1);
    });

    /* I1 (final fix 3): a SIGNATURE of all 00 or all FF is erased, as an erased CAF_ID is: what a write stopped between a
     * CAFD's CAF_ID and its SIGNATURE leaves. The module is invalid, never read only, and never baselined. */
    await test('I1: every CAF_ID intact, the last SIGNATURE all 00 or all FF: invalid, why, never baselined', async () => {
        for (const fill of [0x00, 0xff]) {
            const { p, car, ctx } = setup();
            car.modules[0x40].pages['3456'] = Buffer.alloc(132, fill);
            const m = await discovery.inspect(ctx, 0x40, null);
            eq([m.state, m.reason], ['invalid', 'SIGNATURE erased (coding left incomplete)']);
            eq(m.cafds.map((c) => c.id), ['000044ED', '00007083']);
            eq(backup.list(p).length, 0);
            ok(car.log.every((l) => / 22/.test(l)), 'reads only');
        }
    });
    await test('I1: an erased SIGNATURE after the baseline: invalid, the baseline stays the only one, its digest comes from the baseline', async () => {
        const { p, car, ctx } = setup({ bdcSign: key('bdcNcd', 'md5') });
        const h = await discovery.inspect(ctx, 0x40, null);
        eq([h.state, h.digest], ['ready', 'md5']);
        const base = backup.baselineOf(p, 'WBATESTVIN0TEST01', 0x40);
        car.modules[0x40].pages['3456'] = Buffer.alloc(132);
        const m = await discovery.inspect(ctx, 0x40, null);
        eq([m.state, m.reason, m.digest], ['invalid', 'SIGNATURE erased (coding left incomplete)', 'md5']);
        eq(backup.list(p).map((b) => b.kind), ['baseline']);
        eq(backup.baselineOf(p, 'WBATESTVIN0TEST01', 0x40), base);
    });

    /* F8 */
    await test('F8: a CAFD without CAF_ID or SIGNATURE is not supported, and says so', async () => {
        const { p, car, ctx } = setup();
        const f = path.join(p.db, 'cafd', '000044ED', '008_034_241.json.gz');
        const lay = JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'));
        lay.datagroups = lay.datagroups.filter((g) => g.name !== 'CAF_ID' && g.name !== 'SIGNATURE');
        fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(lay)));
        ctx.db = openDb(p.db);
        const r = await discovery.discover(ctx, { full: true, from: 0x3f, to: 0x41, timeoutMs: 20 });
        const m = r.modules.filter((x) => x.addr === 0x40)[0];
        eq([m.state, m.reason], ['unknown', 'a CAFD without CAF_ID or SIGNATURE (not supported)']);
        eq(m.name, 'BDC_BODY3');
        eq(JSON.parse(fs.readFileSync(path.join(p.state, '40.json'))).reason, 'a CAFD without CAF_ID or SIGNATURE (not supported)');
        eq(backup.list(p).length, 0);
        ok(car.log.every((l) => / 22/.test(l)), 'reads only');
    });
    done();
})();
