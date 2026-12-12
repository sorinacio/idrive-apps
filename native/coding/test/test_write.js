// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { makeDb, LAYOUTS } = require('./fixture_db.js');
const { createCar, contentOf, sysOf } = require('./fake_car.js');
const { createTransport } = require('../transport.js');
const crypto = require('../crypto.js');
const write = require('../write.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-db-'));
const fx = makeDb(dir);
const clone = (p) => { const o = {}; Object.keys(p).forEach((k) => { o[k] = Buffer.from(p[k]); }); return o; };

function bdcPlan(mods, change) {
    const m = mods[0x40];
    const pages = clone(m.pages);
    if (change) change(pages);
    [LAYOUTS.l44ED, LAYOUTS.l7083].forEach((lay) => { pages[sysOf(lay).sig.did] = crypto.signCafd(contentOf(lay, pages), fx.keys.bdc.ncd); });
    return { addr: 0x40, btld: '00005F9E', l3: fx.keys.bdc.l3, cps: Buffer.from('0TEST01', 'latin1'),
        cafds: [{ layout: LAYOUTS.l44ED, pages }, { layout: LAYOUTS.l7083, pages }] };
}

(async () => {
    await test('whole-module write passes the check on a module that erases everything on the first write', async () => {
        const mods = fx.car();
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        const plan = bdcPlan(mods, (p) => { p['3510'][11] &= ~0x20; });
        await write.writeWhole(t, plan, () => {});
        eq(mods[0x40].pages['3510'][11], 0x9b);
        eq(mods[0x40].cps.toString('latin1'), '0TEST01');
        const writes = car.log.filter((l) => / 2e/.test(l)).map((l) => l.slice(5, 9));
        eq(writes, ['3510', '3516', '3517', '3518', '3000', '3070', '3454', '3455', '3456', '37fe']);
        ok(car.log.some((l) => / 31010f01/.test(l)));
    });
    await test('a module that does not answer 10 41 is REFUSED with nothing written', async () => {
        const mods = fx.car();
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0, replyMs: 50 });
        const huPages = clone(mods[0x63].pages);
        let err = null;
        try {
            await write.writeWhole(t, { addr: 0x63, btld: '00003F36', l3: fx.keys.hu.l3, cps: Buffer.from('0TEST01', 'latin1'),
                cafds: [{ layout: LAYOUTS.l3E52, pages: huPages }] }, () => {});
        } catch (e) { err = e; }
        ok(err && err.code === 'REFUSED' && err.wrote === false && err.stage === 'session', err && err.message);
        ok(!car.log.some((l) => / 2e/.test(l)), 'no 2E sent');
    });
    await test('a refused datagroup write after the first one reports wrote: true', async () => {
        const mods = fx.car({ patch: { 0x40: { failWriteDid: '3070' } } });
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        let err = null;
        try { await write.writeWhole(t, bdcPlan(mods), () => {}); } catch (e) { err = e; }
        ok(err && err.stage === 'write' && err.wrote === true, err && err.message);
    });
    await test('a wrong signature fails the check', async () => {
        const mods = fx.car();
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        const plan = bdcPlan(mods);
        plan.cafds[0].pages['3518'] = Buffer.alloc(132, 1);
        let err = null;
        try { await write.writeWhole(t, plan, () => {}); } catch (e) { err = e; }
        ok(err && err.stage === 'check' && err.wrote, err && err.message);
    });
    await test('restart: 10 03, 11 01, then waits for the module', async () => {
        const mods = fx.car();
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0, replyMs: 50 });
        await write.resetModule(t, 0x40, { pollMs: 1, waitMs: 5000 }, () => {});
        eq(mods[0x40].resets, 1);
    });
    await test('a plan with a missing page is rejected before anything is sent', async () => {
        const mods = fx.car();
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        const plan = bdcPlan(mods);
        delete plan.cafds[1].pages['3070'];
        let err = null;
        try { await write.writeWhole(t, plan, () => {}); } catch (e) { err = e; }
        ok(err && err.stage === 'plan' && err.wrote === false && err.code === null, err && err.message);
        eq(car.log.length, 0);
    });
    await test('a plan with a 6-byte CPS is rejected before anything is sent', async () => {
        const mods = fx.car();
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        const plan = bdcPlan(mods);
        plan.cps = Buffer.from('0TEST0', 'latin1');
        let err = null;
        try { await write.writeWhole(t, plan, () => {}); } catch (e) { err = e; }
        ok(err && err.stage === 'plan' && err.wrote === false, err && err.message);
        eq(car.log.length, 0);
    });
    await test('restart resolves once the module went silent and answers again', async () => {
        const mods = fx.car({ patch: { 0x40: { silentAfterReset: 2 } } });
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0, replyMs: 50 });
        await write.resetModule(t, 0x40, { pollMs: 1, waitMs: 5000, graceMs: 60000 }, () => {});
        eq(mods[0x40].resets, 1);
    });
    function rawSpawn(answer) {
        const EventEmitter = require('events');
        return () => {
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stdin = { write(text) {
                text.split('\n').filter(Boolean).forEach((line) => {
                    const m = /^call 0xf8a6 128 1 1 ([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})00[0-9a-f]{4}[0-9a-f]{8}([0-9a-f]*)00$/.exec(line);
                    if (!m) return;
                    const u = answer(parseInt(m[3], 16), Buffer.from(m[4], 'hex'));
                    if (!u) return;
                    const f = Buffer.concat([Buffer.from([0xf0, 0xf2, 0x71, 0x01, 0x0f, 0x0b, parseInt(m[2], 16), 0, u.length]), u]);
                    const len = Buffer.alloc(4); len.writeUInt32BE(f.length);
                    const evl = 'ev 0xf8a6 0x8001 ' + Buffer.concat([len, f, Buffer.alloc(4)]).toString('hex');
                    setImmediate(() => child.stdout.emit('data', 'ok 00000001\n' + evl + '\n'));
                });
            }, end() {} };
            child.kill = () => {};
            return child;
        };
    }
    await test('restart of a module that never goes silent waits for the grace period', async () => {
        const spawn = rawSpawn((sid, d) => (sid === 0x10 ? Buffer.from([0x50, d[0]]) : sid === 0x11 ? Buffer.from([0x51, 1]) : Buffer.from([0x62, 0xf1, 0x86, 1])));
        const t = createTransport({ hmictl: 'x', spawn, startMs: 0, replyMs: 50 });
        const t0 = Date.now();
        await write.resetModule(t, 0x40, { pollMs: 5, graceMs: 50, waitMs: 5000 }, () => {});
        ok(Date.now() - t0 >= 50, 'took ' + (Date.now() - t0));
    });
    await test('11 01 answered 7F 11 22 is a reset error', async () => {
        const spawn = rawSpawn((sid, d) => (sid === 0x10 ? Buffer.from([0x50, d[0]]) : Buffer.from([0x7f, 0x11, 0x22])));
        const t = createTransport({ hmictl: 'x', spawn, startMs: 0, replyMs: 50 });
        let err = null;
        try { await write.resetModule(t, 0x40, { pollMs: 1, waitMs: 500 }, () => {}); } catch (e) { err = e; }
        ok(err && err.stage === 'reset', err && err.message);
    });
    await test('F9: the CPS read-back answer is logged after its write', async () => {
        const mods = fx.car();
        const car = createCar(mods);
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        const lines = [];
        await write.writeWhole(t, bdcPlan(mods, (p) => { p['3510'][11] &= ~0x20; }), (l) => lines.push(l));
        const w = lines.indexOf('-> 2E 37 FE CPS');
        ok(w > 0, lines.join(' | '));
        eq(lines.slice(w + 1, w + 4), ['<- 6E 37 FE', '-> 22 37 FE CPS read back', '<- 62 37 FE 30 54 45 53 54 30 31']);
        eq(lines[w + 4], '-> 10 01 default session');
    });
    done();
})();
