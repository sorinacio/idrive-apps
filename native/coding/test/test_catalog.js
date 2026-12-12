// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The simple list (catalog schema 2): an entry pinned to one layout, or one that names a BMW (FDL) parameter and finds it
 * in any CAFD version of its module. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { makeDb, LAYOUTS, CATALOG } = require('./fixture_db.js');
const { openDb } = require('../db.js');
const view = require('../view.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-catalog-'));
const fx = makeDb(dir);
const mods = fx.car();
const BDC = { addr: 0x40, name: 'BDC_BODY3' };
const HU = { addr: 0x63, name: 'HU_MGU' };
const bdcLayouts = [LAYOUTS.l44ED, LAYOUTS.l7083];
const bdcPages = mods[0x40].pages;
const copy = (o) => JSON.parse(JSON.stringify(o));
const onOff = [{ label: 'Off', fdl: 'nicht_aktiv' }, { label: 'On', fdl: 'aktiv' }];
const named = (o) => Object.assign({ id: 'cc', title: 'Comfort close', category: 'Comfort', module: 'BDC_BODY',
    param: 'FH_KOMFORTSCHLIESSUNG_FB', options: onOff }, o || {});

(async () => {
    await test('by name: the field is found by its FDL name, options by FDL value, the feature as the app knows it', () => {
        const v = view.build(BDC, bdcLayouts, bdcPages, [named({ note: 'Hold the lock button.', tested: false, safety: 'Mind fingers.' })]);
        eq(v.features, [{ id: 'cc', title: 'Comfort close', note: 'Hold the lock button.', category: 'Comfort', tested: false,
            safety: 'Mind fingers.', cafd: 'cafd_000044ed.caf.008_034_241', did: '3510', start: 11, end: 11, mask: 32, current: '01',
            options: [{ hex: '00', label: 'Off' }, { hex: '01', label: 'On' }] }]);
        eq(v.log, []);
    });
    await test('by name: no note, category or safety read as null, and an entry is tested unless it says otherwise', () => {
        const e = named();
        delete e.category;
        const f = view.build(BDC, bdcLayouts, bdcPages, [e]).features[0];
        eq([f.note, f.category, f.safety, f.tested], [null, null, null, true]);
    });
    await test('by name: the field may be in any of the module\'s CAFDs', () => {
        const e = named({ id: 'ts', param: 'PIA_DEFAULT_TIPPBLINKEN_AB_2018',
            options: [{ label: '1 flash', hex: '00' }, { label: '3 flashes', hex: '01' }, { label: '5 flashes', fdl: 'Fuenffachblinken' }] });
        const f = view.build(BDC, bdcLayouts, bdcPages, [e]).features[0];
        eq([f.cafd, f.did, f.start, f.end, f.mask, f.current], ['cafd_00007083.caf.032_142_002', '3070', 14, 14, 3, '01']);
        eq(f.options, [{ hex: '00', label: '1 flash' }, { hex: '01', label: '3 flashes' }, { hex: '02', label: '5 flashes' }]);
    });
    await test('options: one with fdl by that FDL value only, one without by hex that fits the field; the others are dropped', () => {
        const e = named({ id: 'ts', param: 'PIA_DEFAULT_TIPPBLINKEN_AB_2018', options: [
            { label: '1 flash', fdl: 'Einfachblinken', hex: '00' },   // no such label in this version: dropped, never its hex
            { label: '3 flashes', fdl: 'Dreifachblinken' },           // no such label and no hex: dropped
            { label: '5 flashes', fdl: 'Fuenffachblinken', hex: '01' }, // the label, never the hex
            { label: 'Plain 1', hex: '01' },                          // no fdl: its hex
            { label: 'Too big', hex: '04' },                          // does not fit mask 00000011
            { label: 'Too wide', hex: '0001' },                       // two bytes for a one-byte field
            { label: 'Not hex', hex: 'zz' },
            { label: 'Again 1', hex: '01' }] });                      // the same value twice: the first one stays
        eq(view.build(BDC, bdcLayouts, bdcPages, [e]).features[0].options,
            [{ hex: '02', label: '5 flashes' }, { hex: '01', label: 'Plain 1' }]);
    });
    await test('options: an fdl missing from the field\'s values drops the option even with a hex that fits', () => {
        const e = named({ options: [{ label: 'Off', fdl: 'nicht_aktiv' }, { label: 'On', fdl: 'eingeschaltet', hex: '01' }] });
        const v = view.build(BDC, bdcLayouts, bdcPages, [e]);
        eq(v.features, []);
        ok(/^cc: FH_KOMFORTSCHLIESSUNG_FB .*resolves 1 option of 2, skipped$/.test(v.log[0]), v.log[0]);
    });
    await test('options: hex of a multi-byte field must have its width, and reads upper case', () => {
        const e = named({ id: 'mb', param: 'BEL_LIN_SUPPLIER_ID', options: [{ label: 'A', hex: '7fff' }, { label: 'B', hex: '0002' },
            { label: 'Short', hex: '02' }, { label: 'Long', hex: '000002' }] });
        const f = view.build(BDC, bdcLayouts, bdcPages, [e]).features[0];
        eq([f.start, f.end, f.mask, f.current], [0, 1, 255, '7FFF']);
        eq(f.options, [{ hex: '7FFF', label: 'A' }, { hex: '0002', label: 'B' }]);
    });
    await test('fewer than 2 options resolved: the entry is skipped and the view says why', () => {
        const one = named({ options: [{ label: 'On', fdl: 'aktiv' }, { label: 'X', fdl: 'nope' }] });
        const same = named({ id: 'same', options: [{ label: 'On', fdl: 'aktiv' }, { label: 'Also on', hex: '01' }] });
        const v = view.build(BDC, bdcLayouts, bdcPages, [one, same]);
        eq(v.features, []);
        eq(v.log.length, 2);
        ok(/^cc: .*FH_KOMFORTSCHLIESSUNG_FB.*1 option/.test(v.log[0]), v.log[0]);
        ok(/^same: /.test(v.log[1]), v.log[1]);
    });
    await test('conflict: two fields of the module with that name (one CAFD or two): skipped, logged, no guess', () => {
        const inOne = copy(LAYOUTS.l44ED);
        inOne.datagroups[0].fields[1].name = 'FH_KOMFORTSCHLIESSUNG_FB';
        let v = view.build(BDC, [inOne, LAYOUTS.l7083], bdcPages, [named()]);
        eq(v.features, []);
        eq(v.log.length, 1);
        ok(/^cc: FH_KOMFORTSCHLIESSUNG_FB is 2 fields/.test(v.log[0]) && /3510 11-11\/20/.test(v.log[0]) && /3510 11-11\/40/.test(v.log[0]), v.log[0]);
        const inTwo = copy(LAYOUTS.l7083);
        inTwo.datagroups[0].fields[0].name = 'FH_KOMFORTSCHLIESSUNG_FB';
        v = view.build(BDC, [LAYOUTS.l44ED, inTwo], bdcPages, [named()]);
        eq(v.features, []);
        ok(/is 2 fields/.test(v.log[0]) && /cafd_00007083/.test(v.log[0]) && /cafd_000044ed/.test(v.log[0]), v.log[0]);
    });
    await test('only USER datagroups count: a SYSTEM field of that name is no conflict', () => {
        const sys = copy(LAYOUTS.l7083);
        sys.datagroups.filter((g) => g.cls === 'SYSTEM')[0].fields = [{ start: 0, end: 0, mask: 255, name: 'FH_KOMFORTSCHLIESSUNG_FB', values: [] }];
        const v = view.build(BDC, [LAYOUTS.l44ED, sys], bdcPages, [named()]);
        eq(v.features.map((f) => f.did), ['3510']);
        eq(v.log, []);
    });
    await test('module by prefix: BDC_BODY fits BDC_BODY3; HU_MGU and KOMBI fit themselves; nothing else', () => {
        const fits = (module, name) => view.build({ addr: 0x40, name }, bdcLayouts, bdcPages, [named({ module })]).features.length === 1;
        eq([fits('BDC_BODY', 'BDC_BODY3'), fits('BDC_BODY3', 'BDC_BODY3'), fits('BDC', 'BDC_BODY3')], [true, true, true]);
        eq([fits('BDC_BODY4', 'BDC_BODY3'), fits('BDC_BODY3', 'BDC_BODY'), fits('BDC_BODY', null), fits('BDC_BODY', 'XBDC_BODY3')], [false, false, false, false]);
        eq([fits('HU_MGU', 'HU_MGU'), fits('KOMBI', 'KOMBI'), fits('KOMBI', 'DKOMBI4'), fits('HU_MGU', 'HU_NBT')], [true, true, false, false]);
        const hu = named({ id: 'five', module: 'HU_MGU', param: '5_FACH_TIPPBLINKEN' });
        eq(view.build(HU, [LAYOUTS.l3E52], mods[0x63].pages, [hu]).features.map((f) => [f.id, f.current]), [['five', '00']]);
        eq(view.build(BDC, bdcLayouts, bdcPages, [hu]).features, []);
    });
    await test('a name found nowhere, or a field whose page was not read: skipped quietly', () => {
        eq(view.build(BDC, bdcLayouts, bdcPages, [named({ param: 'NOT_THERE' })]), view.build(BDC, bdcLayouts, bdcPages, []));
        const pages = Object.assign({}, bdcPages);
        delete pages['3510'];
        const v = view.build(BDC, bdcLayouts, pages, [named()]);
        eq([v.features, v.log], [[], []]);
    });
    await test('pinned entries work as before, beside named ones, in the catalog\'s order', () => {
        const entries = [named({ id: 'cc_named', param: 'PIA_DEFAULT_TIPPBLINKEN_AB_2018', category: 'Lights',
            options: [{ label: '1 flash', hex: '00' }, { label: '3 flashes', hex: '01' }] })].concat(CATALOG.entries);
        const v = view.build(BDC, bdcLayouts, bdcPages, entries);
        eq(v.features.map((f) => [f.id, f.category, f.tested, f.safety, f.current]),
            [['cc_named', 'Lights', true, null, '01'], ['comfort_close_key', null, true, null, '01']]);
        eq(v.features[1], { id: 'comfort_close_key', title: 'Comfort close windows (key)', note: 'Hold the lock button.', category: null,
            tested: true, safety: null, cafd: 'cafd_000044ed.caf.008_034_241', did: '3510', start: 11, end: 11, mask: 32, current: '01',
            options: [{ hex: '00', label: 'Off' }, { hex: '01', label: 'On' }] });
    });
    await test('pinned entries take category, tested and safety too', () => {
        const e = Object.assign(copy(CATALOG.entries[0]), { category: 'Comfort', tested: false, safety: 'S' });
        const f = view.build(BDC, bdcLayouts, bdcPages, [e]).features[0];
        eq([f.category, f.tested, f.safety], ['Comfort', false, 'S']);
    });
    await test('one feature per id and per field: the first entry wins, the others are logged', () => {
        const pinned = CATALOG.entries[0];   // comfort_close_key, pinned to 3510 11-11/20
        const v = view.build(BDC, bdcLayouts, bdcPages, [pinned, named({ id: 'comfort_close_key', param: 'PIA_DEFAULT_TIPPBLINKEN_AB_2018',
            options: [{ label: 'a', hex: '00' }, { label: 'b', hex: '01' }] }), named({ id: 'cc2' })]);
        eq(v.features.map((f) => f.id), ['comfort_close_key']);
        eq(v.log.length, 2);
        ok(/^comfort_close_key: /.test(v.log[0]) && /^cc2: /.test(v.log[1]), v.log.join(' | '));
    });
    await test('database: a schema 2 catalog loads both forms', () => {
        const cat = { schema: 2, entries: [named(), CATALOG.entries[0]] };
        fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(cat));
        const db = openDb(dir);
        eq(db.catalog(), cat.entries);
        eq(view.build(BDC, bdcLayouts, bdcPages, db.catalog()).features.map((f) => f.id), ['cc']);
    });
    done();
})();
