// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node apps/robertn_coding/tools/test_screens.js */
const assert = require('assert');
const { Screens, ROWS, jsonCache } = require('../src/screens.js');

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
const texts = (v) => v.rows.map((r) => r.text);
const find = (v, re) => v.rows.findIndex((r) => re.test(r.text));

const BDC = { addr: 0x40, name: 'BDC_BODY3', critical: false, state: 'ready', reason: null, view: {
    features: [{ id: 'comfort_close_key', title: 'Comfort close windows (key)', did: '3510', start: 11, end: 11, mask: 32, current: '01',
        options: [{ hex: '00', label: 'Off' }, { hex: '01', label: 'On' }] }],
    groups: [{ cafd: 'cafd_00007083.caf.032_142_002', did: '3070', group: 'LceConfiguration', fields: [
        { start: 14, end: 14, mask: 3, name: 'PIA_DEFAULT_TIPPBLINKEN_AB_2018', current: '01',
            options: [{ hex: '00', label: 'Einfachblinken' }, { hex: '01', label: 'Dreifachblinken' }, { hex: '02', label: 'Fuenffachblinken' }] },
        { start: 9, end: 12, mask: 255, name: null, current: '00000000', options: [] }] }] } };
const DSC = Object.assign({}, BDC, { addr: 0x29, name: 'DSC', critical: true });
const many = [];
for (let i = 0; i < 30; i++) many.push({ addr: 0x10 + i, name: 'M' + i, state: 'unknown', critical: true });
function data(o) {
    o = o || {};
    const mods = { 0x40: BDC, 0x29: DSC };
    return {
        status: o.status === undefined ? { busy: false, job: null, last: null, updated: 1 } : o.status,
        car: o.car === undefined ? { vin: 'WBATESTVIN0TEST01', modules: [{ addr: 0x29, name: 'DSC', state: 'ready', critical: true },
            { addr: 0x40, name: 'BDC_BODY3', state: 'ready', critical: false }] } : o.car,
        module: (a) => mods[a] || null,
        backups: o.backups || [{ file: 'V/40-BDC_BODY3/20261212T110000Z-baseline.json', vin: 'V', addr: 0x40, name: 'BDC_BODY3', kind: 'baseline', read_utc: '2026-12-12T11:00:00.000Z' }]
    };
}
let ids = 0;
const mk = () => new Screens({ now: () => 1000, newId: () => 'id' + (++ids) });

t('no service: a message and no rows', () => {
    const v = mk().render(data({ status: null }));
    assert.ok(/not running/.test(v.status));
    assert.deepStrictEqual(v.rows, []);
});
t('home lists the scan, the modules, backups and restore all', () => {
    const v = mk().render(data());
    assert.deepStrictEqual(texts(v), ['Scan modules again', 'DSC (0x29) – Ready', 'BDC_BODY3 (0x40) – Ready', 'Backups', 'Restore all to baseline']);
    assert.ok(/0TEST01/.test(v.status));
});
t('scan asks the service', () => {
    const s = mk();
    assert.deepStrictEqual(s.press(0, data()), { request: { id: 'id1', action: 'scan', args: { full: true } } });
});
t('busy disables the requests', () => {
    const v = mk().render(data({ status: { busy: true, job: { id: 'x', action: 'scan', step: 'scanning 41', lines: [] }, last: null, updated: 1 } }));
    assert.strictEqual(v.rows[0].enabled, false);
    assert.ok(/Working/.test(v.status));
});
t('paging: 30 modules', () => {
    const s = mk();
    const d = data({ car: { vin: 'V', modules: many } });
    const v = s.render(d);
    assert.ok(v.rows.length <= ROWS);
    const next = find(v, /^Next page/);
    assert.ok(next > 0);
    s.press(next, d);
    assert.ok(/M7 /.test(texts(s.render(d)).join('|')));
});
t('feature: choose Off, the module shows Apply 1 change, confirm sends the exact change', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Features/), d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', 'Comfort close windows (key): On']);
    s.press(1, d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', 'Off', 'On (current)']);
    s.press(1, d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', 'Comfort close windows (key): On → Off']);
    s.press(0, d);
    const apply = find(s.render(d), /^Apply 1 change/);
    assert.ok(apply > 0);
    s.press(apply, d);
    const v = s.render(d);
    assert.ok(texts(v).indexOf('Comfort close windows (key): On → Off') > 0);
    const go = find(v, /parked/);
    const cmd = s.press(go, d);
    assert.deepStrictEqual(cmd.request.action, 'code');
    assert.deepStrictEqual(cmd.request.args, { addr: 0x40, changes: [{ did: '3510', start: 11, end: 11, mask: 32, hex: '00' }], critical_confirmed: false });
    assert.strictEqual(s.top().kind, 'progress');
});
t('choosing the current value again removes the pending change', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Features/), d);
    s.press(1, d); s.press(1, d);
    s.press(1, d); s.press(2, d);
    assert.deepStrictEqual(s.pending[0x40] || [], []);
});
t('expert: group, field, options; a field without options cannot be opened', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Expert/), d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', '3070 LceConfiguration (2)']);
    s.press(1, d);
    const v = s.render(d);
    assert.deepStrictEqual(texts(v), ['← Back', 'PIA_DEFAULT_TIPPBLINKEN_AB_2018: Dreifachblinken', 'byte 9-12 mask 11111111: 00000000']);
    assert.strictEqual(v.rows[2].enabled, false);
    s.press(1, d); s.press(3, d);
    assert.deepStrictEqual(s.pending[0x40].map((c) => [c.did, c.hex]), [['3070', '02']]);
});
t('a critical module needs the confirmation pressed twice', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /DSC/), d);
    s.press(find(s.render(d), /^Features/), d);
    s.press(1, d); s.press(1, d); s.press(0, d);
    s.press(find(s.render(d), /^Apply/), d);
    let go = find(s.render(d), /parked/);
    assert.strictEqual(s.press(go, d), null);
    go = find(s.render(d), /again/);
    const cmd = s.press(go, d);
    assert.strictEqual(cmd.request.args.critical_confirmed, true);
});
t('progress shows the job, then the result; a successful code clears its pending changes', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Features/), d);
    s.press(1, d); s.press(1, d); s.press(0, d);
    s.press(find(s.render(d), /^Apply/), d);
    const cmd = s.press(find(s.render(d), /parked/), d);
    const id = cmd.request.id;
    const busy = data({ status: { busy: true, job: { id, action: 'code', module: 0x40, step: '-> 10 41 coding session', lines: ['reading BDC_BODY3', '-> 10 41 coding session'] }, last: null, updated: 2 } });
    const v = s.render(busy);
    assert.ok(/coding session/.test(v.status));
    assert.strictEqual(v.rows[0].enabled, false);
    assert.ok(texts(v).indexOf('reading BDC_BODY3') > 0);
    const fin = data({ status: { busy: false, job: null, last: { id, action: 'code', ok: true, message: 'coded and verified' }, updated: 3 } });
    assert.ok(/Done: coded and verified/.test(s.render(fin).status));
    assert.deepStrictEqual(s.pending[0x40] || [], []);
});
t('backups of a module and restore', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Backups/), d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', 'BASELINE 2026-12-12 11:00']);
    s.press(1, d);
    const cmd = s.press(find(s.render(d), /parked/), d);
    assert.deepStrictEqual(cmd.request.action, 'restore');
    assert.deepStrictEqual(cmd.request.args, { addr: 0x40, file: 'V/40-BDC_BODY3/20261212T110000Z-baseline.json', critical_confirmed: false });
});
t('restore all always asks twice', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /^Restore all/), d);
    assert.strictEqual(s.press(find(s.render(d), /parked/), d), null);
    const cmd = s.press(find(s.render(d), /again/), d);
    assert.deepStrictEqual(cmd.request, { id: cmd.request.id, action: 'restore_all', args: { critical_confirmed: true } });
});
t('an unsupported module shows why and offers no writes', () => {
    const s = mk();
    const d = data();
    d.module = () => ({ addr: 0x29, name: 'DSC', critical: true, state: 'unknown', reason: 'a CAFD version is not in the database', view: null });
    s.press(find(s.render(d), /DSC/), d);
    const v = s.render(d);
    assert.ok(/not in the database/.test(v.status));
    assert.strictEqual(v.rows[find(v, /^Features/)].enabled, false);
});

const lastOk = (id, action) => data({ status: { busy: false, job: null, last: { id, action: action || 'code', ok: true, message: 'ok' }, updated: 5 } });
const busyData = () => data({ status: { busy: true, job: { id: 'zz', action: 'scan', step: 's', lines: [] }, last: null, updated: 1 } });
function toApply(s, d) {
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Features/), d);
    s.press(1, d); s.press(1, d); s.press(0, d);
    s.press(find(s.render(d), /^Apply/), d);
}
const CHANGED = /This item changed/;
function changedData(mut) {
    const d = data();
    const m = JSON.parse(JSON.stringify(BDC));
    mut(m);
    d.module = (a) => (a === 0x40 ? m : null);
    return d;
}
t('features screen on a module that lost its view: safe page, Back works', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Features/), d);
    const d2 = changedData((m) => { m.view = null; });
    const v = s.render(d2);
    assert.ok(CHANGED.test(v.status));
    assert.deepStrictEqual(texts(v), ['← Back']);
    s.press(0, d2);
    assert.strictEqual(s.top().kind, 'module');
});
t('options screen whose feature vanished: safe page', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Features/), d);
    s.press(1, d);
    const d2 = changedData((m) => { m.view.features = []; });
    const v = s.render(d2);
    assert.ok(CHANGED.test(v.status));
    assert.deepStrictEqual(texts(v), ['← Back']);
    s.press(0, d2);
    assert.strictEqual(s.top().kind, 'features');
});
t('fields and options screens whose group vanished: safe page', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Expert/), d);
    s.press(1, d);
    const d2 = changedData((m) => { m.view.groups = []; });
    assert.ok(CHANGED.test(s.render(d2).status));
    s.press(0, d2);
    assert.strictEqual(s.top().kind, 'expert');
    s.press(1, d); s.press(1, d);
    const d3 = changedData((m) => { m.view.groups[0].fields = []; });
    assert.ok(CHANGED.test(s.render(d3).status));
    s.press(0, d3);
    assert.strictEqual(s.top().kind, 'fields');
});
t('expert screen without a view: safe page', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Expert/), d);
    const v = s.render(changedData((m) => { m.view = null; }));
    assert.ok(CHANGED.test(v.status));
});
t('progress with a busy job without lines renders', () => {
    const s = mk();
    s.press(0, data());
    const v = s.render(data({ status: { busy: true, job: { id: 'id' + ids, action: 'scan', step: 'x' }, last: null, updated: 2 } }));
    assert.ok(/Working/.test(v.status));
});
t('pending of a request that finished while the user was elsewhere is dropped', () => {
    const s = mk(), d = data();
    toApply(s, d);
    const id = s.press(find(s.render(d), /parked/), d).request.id;
    s.press(0, d); s.press(0, d); s.press(0, d);
    assert.strictEqual(s.top().kind, 'home');
    s.render(lastOk(id));
    s.press(find(s.render(d), /BDC_BODY3/), d);
    assert.strictEqual(find(s.render(d), /^Apply/), -1);
});
t('a different VIN clears pending changes and goes Home', () => {
    const s = mk(), d = data();
    toApply(s, d);
    s.press(0, d); 
    assert.ok(s.pending[0x40]);
    const d2 = data({ car: { vin: 'WBAOTHERVIN000000', modules: [{ addr: 0x40, name: 'BDC_BODY3', state: 'ready', critical: false }] } });
    s.render(d2);
    assert.deepStrictEqual(s.pending, {});
    assert.strictEqual(s.top().kind, 'home');
    assert.strictEqual(s.stack.length, 1);
});
t('the armed row keeps the safety wording', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /^Restore all/), d);
    s.press(find(s.render(d), /parked/), d);
    const v = s.render(d);
    assert.ok(/^CRITICAL: car parked, ignition on – press again to /.test(v.rows[find(v, /again/)].text));
});
t('after a successful code, Back from progress returns to the module screen', () => {
    const s = mk(), d = data();
    toApply(s, d);
    const id = s.press(find(s.render(d), /parked/), d).request.id;
    s.render(lastOk(id));
    s.press(0, lastOk(id));
    assert.strictEqual(s.top().kind, 'module');
});
t('after a successful restore, Back does not land on the confirmation', () => {
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Backups/), d);
    s.press(1, d);
    const id = s.press(find(s.render(d), /parked/), d).request.id;
    s.press(0, lastOk(id, 'restore'));
    assert.strictEqual(s.top().kind, 'backups');
});
t('busy disables the write rows', () => {
    let s = mk(), d = data();
    toApply(s, d);
    let b = busyData();
    let v = s.render(b);
    let go = find(v, /parked/);
    assert.strictEqual(v.rows[go].enabled, false);
    assert.strictEqual(s.press(go, b), null);
    s = mk();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Backups/), d);
    s.press(1, d);
    v = s.render(b); go = find(v, /parked/);
    assert.strictEqual(v.rows[go].enabled, false);
    assert.strictEqual(s.press(go, b), null);
    s = mk();
    s.press(find(s.render(d), /^Restore all/), d);
    v = s.render(b); go = find(v, /parked/);
    assert.strictEqual(v.rows[go].enabled, false);
    assert.strictEqual(s.press(go, b), null);
});
t('B2: home shows the boot check\'s message while it is not ok, and the scan line otherwise', () => {
    const boot = { ok: false, message: 'HU_MGU: the check after the reboot could not read the module (x); it is checked again at the next start of the service (restart the head unit)', tries: 3, at: 'x' };
    const st = (b) => data({ status: { busy: false, job: null, last: null, boot: b, updated: 1 } });
    assert.strictEqual(mk().render(st(boot)).status, boot.message);
    const w = { ok: false, waiting: true, message: 'the head unit has not restarted yet; the check runs after its reboot', tries: 1, at: 'x' };
    assert.strictEqual(mk().render(st(w)).status, w.message);
    assert.ok(/0TEST01/.test(mk().render(st({ ok: true, message: 'verified after the reboot', tries: 1, at: 'x' })).status));
    assert.ok(/0TEST01/.test(mk().render(st(undefined)).status));
    const busy = data({ status: { busy: true, job: { id: 'boot', action: 'verify', step: 'reading', lines: [] }, last: null, boot, updated: 1 } });
    assert.ok(/^Working: verify/.test(mk().render(busy).status));
    const s = mk(), d = data();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    assert.ok(/BDC_BODY3 \(0x40\) – Ready/.test(s.render(st(boot)).status), 'only the home screen shows it');
});
t('F15: an invalid module\'s page shows Backups / restore first', () => {
    const s = mk(), d = data();
    const inv = Object.assign({}, BDC, { state: 'invalid', reason: 'CAF_ID erased (coding left incomplete)' });
    d.module = (a) => (a === 0x40 ? inv : null);
    s.press(find(s.render(d), /BDC_BODY3/), d);
    const v = s.render(d);
    assert.deepStrictEqual(texts(v), ['← Back', 'Backups / restore', 'Features (1)', 'Expert', 'Back up now']);
    assert.ok(/INVALID/.test(v.status), v.status);
    s.press(1, d);
    assert.strictEqual(s.top().kind, 'backups');
    const r = mk();
    r.press(find(r.render(data()), /BDC_BODY3/), data());
    assert.deepStrictEqual(texts(r.render(data())), ['← Back', 'Features (1)', 'Expert', 'Back up now', 'Backups / restore'], 'other states keep their order');
});
t('F5: a state file is parsed again only when it changes (inode, size, mtime)', () => {
    let st = { ino: 7, size: 9, mtimeMs: 1000 }, text = '{"a":1}', reads = 0, stats = 0;
    const io = {
        statSync: (f) => { stats++; if (f === 'gone') { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return st; },
        readFileSync: () => { reads++; return text; }
    };
    const read = jsonCache(io);
    const first = read('car.json');
    assert.deepStrictEqual(first, { a: 1 });
    assert.strictEqual(read('car.json'), first, 'the same parse is handed out');
    assert.strictEqual(reads, 1);
    text = '{"a":2}';
    st = { ino: 8, size: 9, mtimeMs: 1000 };   // a new file renamed into place
    assert.deepStrictEqual(read('car.json'), { a: 2 });
    st = { ino: 8, size: 9, mtimeMs: 2000 }; text = '{"a":3}';
    assert.deepStrictEqual(read('car.json'), { a: 3 });
    st = { ino: 8, size: 10, mtimeMs: 2000 }; text = '{"a":44}';
    assert.deepStrictEqual(read('car.json'), { a: 44 });
    assert.strictEqual(reads, 4);
    assert.strictEqual(read('gone'), null);
    st = { ino: 9, size: 3, mtimeMs: 1 }; text = 'not json';
    assert.strictEqual(read('car.json'), null);
    st = { ino: 9, size: 3, mtimeMs: 2 }; text = '{"b":1}';
    assert.deepStrictEqual(read('car.json'), { b: 1 });
    st = { size: 3, mtime: new Date(5) }; text = '{"c":1}';   // a stat without ino or mtimeMs
    assert.deepStrictEqual(read('car.json'), { c: 1 });
    assert.strictEqual(read('car.json').c, 1);
    assert.strictEqual(reads, 7);
});
t('F5: the app reads the state files through the cache', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'robertn_coding.js'), 'utf8');
    assert.ok(/const readState = jsonCache\(fs\);/.test(src), 'no cache made');
    assert.ok(/car: readState\(path\.join\(STATE, 'car\.json'\)\)/.test(src), 'car.json is not read through the cache');
    assert.ok(/readState\(path\.join\(STATE, hx2\(addr\) \+ '\.json'\)\)/.test(src), '<addr>.json is not read through the cache');
});
/* The simple list with categories, untested codings and safety notes (catalog schema 2). */
function feat(id, title, category, o) {
    const n = Number(id.replace(/\D/g, '')) || 0;
    return Object.assign({ id, title, note: null, category, tested: true, safety: null, cafd: 'cafd_000044ed.caf.008_034_241',
        did: '3510', start: n, end: n, mask: 1, current: '01', options: [{ hex: '00', label: 'Off' }, { hex: '01', label: 'On' }] }, o || {});
}
function withFeatures(features, groups) {
    const d = data();
    const m = Object.assign({}, BDC, { view: { features, groups: groups || [] } });
    d.module = (a) => (a === 0x40 ? m : null);
    return d;
}
function toFeatures(s, d) {
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Features/), d);
}
t('features: grouped by category in the order the categories first appear, one header row each, which cannot be pressed', () => {
    const d = withFeatures([feat('f1', 'Welcome light', 'Lights'), feat('f2', 'Comfort close', 'Comfort'), feat('f3', 'Turn signal', 'Lights')]);
    const s = mk();
    toFeatures(s, d);
    const v = s.render(d);
    assert.deepStrictEqual(texts(v), ['← Back', '— Lights —', 'Welcome light: On', 'Turn signal: On', '— Comfort —', 'Comfort close: On']);
    assert.deepStrictEqual(v.rows.map((r) => r.enabled), [true, false, true, true, false, true]);
    assert.strictEqual(s.press(1, d), null);
    assert.strictEqual(s.top().kind, 'features');
    s.press(3, d);
    assert.strictEqual(s.top().id, 'f3');
});
t('features: those without a category come under Other; a list without any category has no headers', () => {
    let s = mk(), d = withFeatures([feat('f1', 'A', null), feat('f2', 'B', 'Lights')]);
    toFeatures(s, d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', '— Other —', 'A: On', '— Lights —', 'B: On']);
    s = mk(); d = withFeatures([feat('f1', 'A', null), feat('f2', 'B')]);
    delete d.module(0x40).view.features[1].category;
    toFeatures(s, d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', 'A: On', 'B: On']);
});
t('features: an untested coding is marked after its title, here and on the confirmation', () => {
    const s = mk(), d = withFeatures([feat('f1', 'Sport displays', 'Displays', { tested: false }), feat('f2', 'Other thing', 'Displays')]);
    toFeatures(s, d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', '— Displays —', 'Sport displays (untested): On', 'Other thing: On']);
    s.press(2, d);
    assert.ok(/^Sport displays \(untested\)/.test(s.render(d).status), s.render(d).status);
    s.press(1, d); s.press(0, d);
    s.press(find(s.render(d), /^Apply/), d);
    assert.ok(texts(s.render(d)).indexOf('Sport displays (untested): On → Off') > 0, texts(s.render(d)).join(' | '));
});
t('features: the current value is its option\'s label, or the raw hex when no option has it', () => {
    const s = mk(), d = withFeatures([feat('f1', 'A', 'X', { current: '03' }), feat('f2', 'B', 'X', { current: '00' })]);
    toFeatures(s, d);
    assert.deepStrictEqual(texts(s.render(d)), ['← Back', '— X —', 'A: 03', 'B: Off']);
});
t('confirm: a coding\'s safety note is shown under its change, wrapped to the row width, also for a change made in Expert', () => {
    const safety = 'Only where the law allows it. The car may then warn differently: check every light after coding, before you drive at night again.';
    const f = feat('f1', 'Lights thing', 'Lights', { safety, did: '3070', start: 14, end: 14, mask: 3, current: '01',
        options: [{ hex: '00', label: '1 flash' }, { hex: '01', label: '3 flashes' }] });
    const g = { cafd: 'cafd_00007083.caf.032_142_002', did: '3070', group: 'LceConfiguration', fields: [
        { start: 14, end: 14, mask: 3, name: 'PIA_DEFAULT_TIPPBLINKEN_AB_2018', current: '01', options: [{ hex: '00', label: 'Einfachblinken' }, { hex: '01', label: 'Dreifachblinken' }] }] };
    const d = withFeatures([f, feat('f2', 'Plain', 'Lights')], [g]);
    let s = mk();
    toFeatures(s, d);
    s.press(2, d); s.press(1, d);   // Lights thing → 1 flash
    s.press(3, d); s.press(1, d);   // Plain → Off
    s.press(0, d);
    s.press(find(s.render(d), /^Apply 2/), d);
    const v = s.render(d);
    let rows = texts(v);
    const i = rows.indexOf('Lights thing: 3 flashes → 1 flash');
    const j = rows.indexOf('Plain: On → Off');
    assert.ok(i > 0 && j > i + 2, rows.join(' | '));
    const notes = rows.slice(i + 1, j);
    assert.ok(/^Safety: /.test(notes[0]), notes.join(' | '));
    assert.ok(notes.every((n) => n.length <= 80), notes.join(' | '));
    assert.strictEqual(notes.join(' ').replace(/^Safety: /, ''), safety);
    assert.ok(v.rows.slice(i + 1, j).every((r) => r.act === null));
    s = mk();
    s.press(find(s.render(d), /BDC_BODY3/), d);
    s.press(find(s.render(d), /^Expert/), d);
    s.press(1, d); s.press(1, d); s.press(1, d);   // 3070 → the field → Einfachblinken
    s.press(0, d); s.press(0, d);
    s.press(find(s.render(d), /^Apply 1/), d);
    rows = texts(s.render(d));
    assert.ok(/^Safety: Only where/.test(rows[rows.indexOf('PIA_DEFAULT_TIPPBLINKEN_AB_2018: Dreifachblinken → Einfachblinken') + 1]), rows.join(' | '));
});
t('features: 61 in 4 categories page within the rows, every feature once, each page headed by its category', () => {
    const cats = ['Lights', 'Comfort', 'Displays', 'Sound'];
    const list = [];
    for (let i = 0; i < 61; i++) list.push(feat('f' + i, 'Feature ' + i, cats[(i * 7 + (i >> 3)) % 4], { tested: i % 5 !== 0 }));
    const firstAt = (c) => list.findIndex((f) => f.category === c);
    const want = [];
    cats.slice().sort((a, b) => firstAt(a) - firstAt(b)).forEach((c) => list.filter((f) => f.category === c).forEach((f) => want.push(f.title)));
    assert.notDeepStrictEqual(want, list.map((f) => f.title), 'the list is not already grouped');
    const d = withFeatures(list);
    const s = mk();
    toFeatures(s, d);
    const titleOf = (text) => text.replace(/ \(untested\)/, '').replace(/: On$/, '');
    const seen = [];
    let v = s.render(d), pages = 0;
    const total = Number(/\(1\/(\d+)\)/.exec(texts(v).join('|'))[1]);
    for (;;) {
        pages++;
        assert.ok(v.rows.length <= ROWS, 'page ' + pages + ' has ' + v.rows.length + ' rows');
        const nav = find(v, /^Previous page/);
        const items = v.rows.slice(1, nav);
        assert.ok(nav > 1 && /^— .* —$/.test(items[0].text), 'page ' + pages + ' starts with its category: ' + texts(v).join(' | '));
        assert.ok(!/^— /.test(items[items.length - 1].text), 'page ' + pages + ' ends on a header');
        let cat = null;
        items.forEach((r) => {
            if (/^— /.test(r.text)) { cat = r.text.slice(2, -2); assert.strictEqual(r.enabled, false); return; }
            const f = list.filter((x) => x.title === titleOf(r.text))[0];
            assert.strictEqual(f.category, cat, f.title + ' under ' + cat);
            assert.strictEqual(/\(untested\)/.test(r.text), f.tested === false, r.text);
            seen.push(f.title);
        });
        const next = find(v, /^Next page/);
        if (!v.rows[next].enabled) break;
        s.press(next, d);
        v = s.render(d);
    }
    assert.deepStrictEqual(seen, want);
    assert.strictEqual(pages, total);
    const last = v.rows.filter((r) => /^Feature/.test(r.text)).pop();
    s.press(v.rows.indexOf(last), d);
    assert.strictEqual(s.top().kind, 'options');
    assert.strictEqual(list.filter((f) => f.id === s.top().id)[0].title, titleOf(last.text));
});
t('src/ runs on node 8', () => {
    const fs = require('fs'), path = require('path');
    const dir = path.join(__dirname, '..', 'src');
    fs.readdirSync(dir).forEach((f) => {
        const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
        [/\?\./, /\?\?/, /\.flat\(/, /Object\.fromEntries/, /catch\s*\{/].forEach((re) => assert.ok(!re.test(src), f + ' uses ' + re));
    });
});
console.log(failed ? failed + ' failing' : 'all ' + passed + ' passing');
process.exitCode = failed ? 1 : 0;
