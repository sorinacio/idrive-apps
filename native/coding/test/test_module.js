// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { makeDb } = require('./fixture_db.js');
const { createCar } = require('./fake_car.js');
const { createTransport } = require('../transport.js');
const { openDb } = require('../db.js');
const mod = require('../module.js');

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-db-'));
    const fx = makeDb(dir);
    const db = openDb(dir);
    await test('database: keys, layouts, names, catalog', () => {
        eq(db.key('00005f9e').ncd.modulus_hex, fx.keys.bdc.ncd.modulus_hex);
        eq(db.key('DEADBEEF'), null);
        eq(db.layout('00007083', '032_142_002').datagroups[1].did, '3070');
        eq(db.layout('00007083', '999_999_999'), null);
        eq(db.moduleName(0x40, ['00007083']), 'BDC_BODY3');
        eq(db.moduleName(0x63, ['00003E52']), 'HU_MGU');
        eq(db.moduleName(0x55, []), null);
        eq(db.catalog().length, 3);
    });
    await test('read every datagroup and verify the signatures', async () => {
        const car = createCar(fx.car());
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        const layouts = [db.layout('000044ED', '008_034_241'), db.layout('00007083', '032_142_002')];
        const pages = await mod.readPages(t, 0x40, layouts);
        eq(Object.keys(pages).sort(), ['3000', '3070', '3454', '3455', '3456', '3510', '3516', '3517', '3518']);
        const a = mod.analyze(layouts, pages, db.key('00005F9E').ncd);
        eq(a.map((c) => [c.id, c.cafOk, c.cafErased, c.sigOk]), [['000044ED', true, false, true], ['00007083', true, false, true]]);
        ok(car.log.every((l) => / 22/.test(l)), 'reads only');
    });
    await test('erased metadata reads as erased and unverified', async () => {
        const car = createCar(fx.car({ bdcErased: true }));
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0 });
        const layouts = [db.layout('000044ED', '008_034_241'), db.layout('00007083', '032_142_002')];
        const a = mod.analyze(layouts, await mod.readPages(t, 0x40, layouts), db.key('00005F9E').ncd);
        eq(a.map((c) => [c.cafErased, c.sigOk]), [[true, false], [true, false]]);
    });
    await test('I1: a SIGNATURE of all 00 or all FF reads as erased; a real one, or one with a single other byte, does not', async () => {
        const layouts = [db.layout('000044ED', '008_034_241'), db.layout('00007083', '032_142_002')];
        const pages = await mod.readPages(createTransport({ hmictl: 'x', spawn: createCar(fx.car()).spawn, startMs: 0 }), 0x40, layouts);
        const ncd = db.key('00005F9E').ncd;
        eq(mod.analyze(layouts, pages, ncd).map((c) => c.sigErased), [false, false]);
        pages['3456'] = Buffer.alloc(132);
        eq(mod.analyze(layouts, pages, ncd).map((c) => [c.cafErased, c.sigErased, c.sigOk]), [[false, false, true], [false, true, false]]);
        pages['3456'] = Buffer.alloc(132, 0xff);
        eq(mod.analyze(layouts, pages, ncd).map((c) => c.sigErased), [false, true]);
        pages['3456'][7] = 0x00;
        eq(mod.analyze(layouts, pages, ncd).map((c) => c.sigErased), [false, false]);
    });
    await test('a missing datagroup is an error', async () => {
        const car = createCar(fx.car());
        const t = createTransport({ hmictl: 'x', spawn: car.spawn, startMs: 0, replyMs: 50 });
        let msg = '';
        try { await mod.readPages(t, 0x40, [{ datagroups: [{ did: '3999', cls: 'USER', length: 4 }] }]); } catch (e) { msg = e.message; }
        ok(/3999/.test(msg), msg);
    });
    done();
})();
