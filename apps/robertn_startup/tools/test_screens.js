// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node apps/robertn_startup/tools/test_screens.js */
const assert = require('assert');
const { Screens, ROWS } = require('../src/screens.js');

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
const texts = (v) => v.rows.map((r) => r.text);
const find = (v, re) => v.rows.findIndex((r) => re.test(r.text));
function status(o) {
    o = o || {};
    return Object.assign({ updated: 1, last: null, customApps: { ok: true },
        apps: [
            { id: 'jap_sysmon', version: '1.0.6', uid: 12245, now: 'autostart', next: 'autostart', def: 'autostart', saved: null, running: true, rssMb: 67, swapMb: 11 },
            { id: 'robertn_waze_cluster', version: '0.6.26', uid: 12230, now: 'autostart', next: 'autostart', def: 'autostart', saved: null, running: true, rssMb: 39, swapMb: 19 },
            { id: 'sys_monitor', version: '1.0.9', uid: 12221, now: 'manually', next: 'manually', def: 'manually', saved: null, running: false, rssMb: 0, swapMb: 0 },
            { id: 'odd', version: null, uid: null, now: 'lum', next: 'lum', def: 'manually', saved: null, running: false, rssMb: 0, swapMb: 0 }],
        memory: { limitMb: 1000, usageMb: 977, maxMb: 1000, failcnt: 125214, swapMb: 355, memswMb: 2000, availMb: 1595, savedMb: null, bmwMb: 1000,
            choices: [{ mb: 1000, why: null }, { mb: 1100, why: null }, { mb: 1200, why: null }, { mb: 1300, why: null },
                { mb: 1400, why: null }, { mb: 1500, why: 'the head unit would keep under 400 MB free (1595 MB free now)' }] } }, o);
}
/* each Screens numbers its own requests: id1, id2, … */
const mk = (now) => { let n = 0; return new Screens({ now: now || (() => 1000), newId: () => 'id' + (++n) }); };
const d = (o) => ({ status: status(o) });

t('no service: a message and no rows', () => {
    const v = mk().render({ status: null });
    assert.ok(/not running/.test(v.status));
    assert.deepStrictEqual(v.rows, []);
});
t('home: memory first, then every app with what it does and its memory', () => {
    const v = mk().render(d());
    assert.deepStrictEqual(texts(v), ['Memory for apps: 1000 MB (BMW default)',
        'jap_sysmon – starts by itself · 78 MB', 'robertn_waze_cluster – starts by itself · 58 MB',
        'sys_monitor – starts when opened', 'odd – lum (not switchable)']);
    assert.ok(/977\/1000 MB/.test(v.status) && /355 MB in swap/.test(v.status), v.status);
});
t('home: a switch waiting for the next start says so; a kept memory setting is shown', () => {
    const s = status();
    s.apps[0].next = 'manually'; s.apps[0].saved = 'manually';
    s.memory.limitMb = 1200; s.memory.savedMb = 1200;
    const v = mk().render({ status: s });
    assert.strictEqual(v.rows[1].text, 'jap_sysmon – starts by itself → when opened, from the next start · 78 MB');
    assert.strictEqual(v.rows[0].text, 'Memory for apps: 1200 MB (kept at every start)');
});
t('custom_apps.json unreadable: the error in the status', () => {
    const v = mk().render(d({ customApps: { ok: false, error: 'no /x/custom_apps.json' }, apps: [] }));
    assert.ok(/no \/x\/custom_apps.json/.test(v.status));
});
t('an app: switch off asks the service', () => {
    const s = mk();
    s.press(find(s.render(d()), /^sys_monitor/), d());
    const v = s.render(d());
    assert.strictEqual(v.rows[0].text, '← Back');
    assert.strictEqual(v.rows[1].text, 'Start by itself: turn ON');
    assert.deepStrictEqual(s.press(1, d()), { request: { id: 'id1', action: 'autostart', args: { app: 'sys_monitor', on: true } } });
});
t('an app that works in the background: turning it off needs a second press with the warning', () => {
    const s = mk();
    s.press(find(s.render(d()), /^robertn_waze_cluster/), d());
    assert.strictEqual(s.render(d()).rows[1].text, 'Start by itself: turn OFF');
    assert.strictEqual(s.press(1, d()), null);
    assert.ok(/Press again/.test(s.render(d()).rows[1].text) && /background/.test(s.render(d()).rows[1].text));
    const r = s.press(1, d());
    assert.deepStrictEqual(r.request.args, { app: 'robertn_waze_cluster', on: false });
});
t('a lum app cannot be switched', () => {
    const s = mk();
    s.press(find(s.render(d()), /^odd/), d());
    const v = s.render(d());
    assert.strictEqual(v.rows[1].enabled, false);
});
t('memory: choices with why not; one opens for now / at every start; BMW default asks at once', () => {
    const s = mk();
    s.press(0, d());
    let v = s.render(d());
    assert.deepStrictEqual(texts(v), ['← Back', '1100 MB', '1200 MB', '1300 MB', '1400 MB',
        '1500 MB – the head unit would keep under 400 MB free (1595 MB free now)', 'BMW default (1000 MB)']);
    assert.strictEqual(v.rows[5].enabled, false);
    assert.ok(/1000 MB/.test(v.status) && /125214/.test(v.status) && /1595 MB free/.test(v.status), v.status);
    s.press(2, d());
    v = s.render(d());
    assert.deepStrictEqual(texts(v), ['← Back', '1200 MB for now (until the next start)', '1200 MB at every start']);
    assert.deepStrictEqual(s.press(2, d()), { request: { id: 'id1', action: 'memory', args: { mb: 1200, keep: true } } });
    assert.deepStrictEqual(texts(s.render(d())).slice(0, 2), ['← Back', '1100 MB']);
    const s2 = mk();
    s2.press(0, d());
    assert.deepStrictEqual(s2.press(6, d()), { request: { id: 'id1', action: 'memory_default', args: {} } });
});
t('the answer: shown in the status, and busy until it comes or 5 s pass', () => {
    let now = 1000;
    const s = mk(() => now);
    s.press(find(s.render(d()), /^sys_monitor/), d());
    s.press(1, d());
    assert.ok(/Asked the service/.test(s.render(d()).status));
    assert.strictEqual(s.render(d()).rows[1].enabled, false);
    const v = s.render(d({ last: { id: 'id1', action: 'autostart', ok: true, message: 'sys_monitor starts by itself from the next start of the iDrive' } }));
    assert.ok(/^Done: sys_monitor starts by itself/.test(v.status), v.status);
    const s3 = mk(() => now);
    s3.press(0, d()); s3.press(6, d());
    now += 6000;
    assert.ok(/did not answer/.test(s3.render(d()).status));
});
t('paging: 30 apps fit with page rows', () => {
    const many = [];
    for (let i = 0; i < 30; i++) many.push({ id: 'app' + i, version: '1', uid: 1, now: 'manually', next: 'manually', def: 'manually', saved: null, running: false, rssMb: 0, swapMb: 0 });
    const s = mk();
    const v = s.render(d({ apps: many }));
    assert.ok(v.rows.length <= ROWS);
    const next = find(v, /^Next page/);
    s.press(next, d({ apps: many }));
    assert.ok(/Previous page \(2\//.test(texts(s.render(d({ apps: many }))).join('|')));
});
console.log(failed ? failed + ' failing' : 'all ' + passed + ' passing');
if (failed) process.exitCode = 1;
