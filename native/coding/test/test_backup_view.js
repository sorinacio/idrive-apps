// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { makeDb, LAYOUTS, CATALOG } = require('./fixture_db.js');
const { paths } = require('../paths.js');
const backup = require('../backup.js');
const view = require('../view.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-root-'));
const p = paths({ CODING_ROOT: root, CODING_RUN: path.join(root, 'run'), CODING_LOCK: path.join(root, 'lock') });
const fx = makeDb(p.db);
const mods = fx.car();
const m = { vin: 'WBATESTVIN0TEST01', addr: 0x40, name: 'BDC_BODY3', btld: '00005F9E', svkHex: '0101' };
const layouts = [LAYOUTS.l44ED, LAYOUTS.l7083];
const at = (s) => new Date(Date.UTC(2026, 11, 12, 10, 0, s));

(async () => {
    await test('baseline once, pre-write kept to 50, index written', () => {
        const b = backup.make(m, layouts, mods[0x40].pages, mods[0x40].cps, 'baseline', at(0));
        const first = backup.save(p, b, at(0));
        eq(backup.save(p, backup.make(m, layouts, mods[0x40].pages, mods[0x40].cps, 'baseline', at(1)), at(1)), first);
        for (let i = 0; i < 52; i++) backup.save(p, backup.make(m, layouts, mods[0x40].pages, mods[0x40].cps, 'pre-write', at(10 + i)), at(10 + i));
        const all = backup.list(p);
        eq(all.filter((x) => x.kind === 'pre-write').length, 50);
        eq(all.filter((x) => x.kind === 'baseline').length, 1);
        eq(backup.baselineOf(p, m.vin, 0x40), first);
        ok(fs.existsSync(path.join(p.backups, 'index.json')));
        if (process.platform !== 'win32') eq(fs.statSync(path.join(p.backups, first)).mode & 0o777, 0o600);
    });
    await test('a backup holds every page and loads back to the same bytes', () => {
        const rel = backup.baselineOf(p, m.vin, 0x40);
        const b = backup.load(p, rel);
        eq(b.cafds.map((c) => c.cafd), ['cafd_000044ed.caf.008_034_241', 'cafd_00007083.caf.032_142_002']);
        const pages = backup.pagesOf(b);
        Object.keys(mods[0x40].pages).forEach((d) => ok(pages[d].equals(mods[0x40].pages[d]), d));
        eq(b.cps, Buffer.from('0TEST01', 'latin1').toString('hex'));
    });
    await test('view: catalog features with current values; expert groups for USER datagroups', () => {
        const v = view.build(m, layouts, mods[0x40].pages, CATALOG.entries);
        eq(v.features.map((f) => [f.id, f.current]), [['comfort_close_key', '01']]);
        eq(v.features[0].options, [{ hex: '00', label: 'Off' }, { hex: '01', label: 'On' }]);
        eq(v.groups.map((g) => g.did), ['3510', '3000', '3070']);
        const f = v.groups[2].fields[0];
        eq([f.name, f.current], ['PIA_DEFAULT_TIPPBLINKEN_AB_2018', '01']);
        eq(f.options, [{ hex: '01', label: null }, { hex: '00', label: null }, { hex: '02', label: 'Fuenffachblinken' }]);
    });
    await test('no backup is replaced: same-stamp saves get -2, -3; a baseline is decided by file names', () => {
        const mm = { vin: 'WBAUNIQ0000000001', addr: 0x41, name: 'MOD_X', btld: '0', svkHex: null };
        const mk = (k, t) => backup.make(mm, layouts, mods[0x40].pages, null, k, t);
        const a = backup.save(p, mk('pre-write', at(30)), at(30));
        const b = backup.save(p, mk('pre-write', at(30)), at(30));
        const c = backup.save(p, mk('pre-write', at(30)), at(30));
        ok(a !== b && b !== c && a !== c);
        ok(/-pre-write-2\.json$/.test(b) && /-pre-write-3\.json$/.test(c), b + ' ' + c);
        const files = backup.list(p).filter((x) => x.vin === mm.vin).map((x) => x.file);
        eq(files.sort(), [a, b, c].sort());
        const first = backup.save(p, mk('baseline', at(31)), at(31));
        fs.writeFileSync(path.join(p.backups, first), 'not json{');
        eq(backup.baselineOf(p, mm.vin, 0x41), first);
        eq(backup.save(p, mk('baseline', at(32)), at(32)), first);
        eq(fs.readdirSync(path.join(p.backups, mm.vin, '41-MOD_X')).filter((f) => /baseline/.test(f)).length, 1);
    });
    await test('module and VIN directory names are path-safe', () => {
        const mm = { vin: 'W/../VIN', addr: 0x42, name: 'A/B..C', btld: '0', svkHex: null };
        const rel = backup.save(p, backup.make(mm, layouts, mods[0x40].pages, null, 'baseline', at(40)), at(40));
        const abs = path.resolve(p.backups, rel);
        ok(abs.indexOf(path.resolve(p.backups) + path.sep) === 0);
        eq(path.relative(p.backups, abs).split(path.sep).length, 3);
        eq(backup.baselineOf(p, mm.vin, 0x42), rel);
        ok(fs.existsSync(abs));
    });
    await test('view: multi-byte catalog options use the field width; SYSTEM and missing pages are skipped', () => {
        const mb = { id: 'mb', title: 'T', cafd: '00007083', did: '3070', hash: '84d76b1c0e7788da', start: 0, end: 1, mask: 255,
            options: [{ value: 0x7FFF, label: 'A' }, { value: 2, label: 'B' }] };
        const v = view.build(m, layouts, mods[0x40].pages, [mb]);
        eq(v.features.map((x) => [x.id, x.current]), [['mb', '7FFF']]);
        eq(v.features[0].options, [{ hex: '7FFF', label: 'A' }, { hex: '0002', label: 'B' }]);
        const sysLay = { cafd: 'cafd_00009999.caf.1', id: '00009999', version: '1', datagroups: [
            { did: '3999', cls: 'SYSTEM', name: 'X', length: 2, hash: 'hh', fields: [{ start: 0, end: 0, mask: 255, name: null, values: [] }] }] };
        const sy = { id: 'sy', title: 'S', cafd: '00009999', did: '3999', hash: 'hh', start: 0, end: 0, mask: 255, options: [{ value: 0, label: 'Z' }] };
        eq(view.build(m, [sysLay], { '3999': Buffer.from('0102', 'hex') }, [sy]).features, []);
        const usr = { id: 'u', title: 'U', cafd: '00007083', did: '3070', hash: '84d76b1c0e7788da', start: 0, end: 1, mask: 255, options: [] };
        eq(view.build(m, layouts, {}, [usr]).features, []);
    });
    await test('M14: a pre-write save never prunes the backup named by keep (the one being restored)', () => {
        const mm = { vin: 'WBAKEEP0000000001', addr: 0x44, name: 'MOD_K', btld: '0', svkHex: null };
        const mk = (t) => backup.make(mm, layouts, mods[0x40].pages, null, 'pre-write', t);
        const first = backup.save(p, mk(at(100)), at(100));
        for (let i = 1; i < backup.KEEP_PRE_WRITE; i++) backup.save(p, mk(at(100 + i)), at(100 + i));
        const next = backup.save(p, mk(at(200)), at(200), { keep: first });
        ok(fs.existsSync(path.join(p.backups, first)), 'the backup being restored is kept');
        ok(fs.existsSync(path.join(p.backups, next)));
        backup.save(p, mk(at(201)), at(201));   // without keep the oldest goes as before
        ok(!fs.existsSync(path.join(p.backups, first)));
    });
    done();
})();
