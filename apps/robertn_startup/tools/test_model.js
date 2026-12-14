// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node apps/robertn_startup/tools/test_model.js */
const assert = require('assert');
const { Model, TABS } = require('../ui/model.js');

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
function status(o) {
    return Object.assign({ updated: 1, last: null, customApps: { ok: true },
        apps: [
            { id: 'jap_sysmon', version: '1.0.6', uid: 12245, now: 'autostart', next: 'autostart', def: 'autostart', saved: null, running: true, rssMb: 67, swapMb: 11 },
            { id: 'robertn_waze_cluster', version: '0.6.26', uid: 12230, now: 'autostart', next: 'autostart', def: 'autostart', saved: null, running: true, rssMb: 39, swapMb: 19 },
            { id: 'sys_monitor', version: '1.0.9', uid: 12221, now: 'manually', next: 'manually', def: 'manually', saved: null, running: false, rssMb: 0, swapMb: 0 },
            { id: 'edrive', version: '2.0.1', uid: 12240, now: 'autostart', next: 'manually', def: 'autostart', saved: 'manually', running: true, rssMb: 50, swapMb: 0 },
            { id: 'odd', version: null, uid: null, now: 'lum', next: 'lum', def: 'manually', saved: null, running: false, rssMb: 0, swapMb: 0 }],
        memory: { limitMb: 1000, usageMb: 977, maxMb: 1000, failcnt: 125214, swapMb: 355, memswMb: 2000, availMb: 1595, savedMb: null, bmwMb: 1000,
            choices: [{ mb: 1000, why: null }, { mb: 1100, why: null }, { mb: 1200, why: null }, { mb: 1300, why: null },
                { mb: 1400, why: null }, { mb: 1500, why: 'the head unit would keep under 400 MB free (1595 MB free now)' }] } }, o);
}
/* each model numbers its own requests: id1, id2, ...; the clock is in our hands */
function mk() {
    let n = 0;
    const clock = { now: 1000 };
    const m = new Model({ now: () => clock.now, newId: () => 'id' + (++n) });
    m.clock = clock;
    return m;
}

t('no service: says so, on whichever tab', () => {
    const v = mk().view(null);
    assert.strictEqual(v.service, false);
    assert.strictEqual(v.stale, false);
    assert.strictEqual(v.tab, 'apps');
    assert.deepStrictEqual(TABS, ['apps', 'memory']);
});

t('a status older than 30 s: the service is taken as stopped', () => {
    const m = mk();
    m.clock.now = 1 + 30001;
    const v = m.view(status());
    assert.deepStrictEqual([v.service, v.stale], [false, true]);
    m.clock.now = 1 + 29000;
    assert.strictEqual(m.view(status()).service, true);
});

t('the apps: what each does at the next start, its memory, and the counts', () => {
    const v = mk().view(status());
    assert.strictEqual(v.service, true);
    assert.deepStrictEqual(v.apps.map((a) => [a.id, a.on, a.lum, a.pill, a.rssMb + a.swapMb]), [
        ['jap_sysmon', true, false, null, 78],
        ['robertn_waze_cluster', true, false, null, 58],
        ['sys_monitor', false, false, null, 0],
        ['edrive', false, false, 'OFF AT NEXT START', 50],
        ['odd', false, true, 'LUM', 0]]);
    assert.strictEqual(v.autostart, 3);
    assert.strictEqual(v.changes, 1);
    assert.strictEqual(v.error, null);
    assert.strictEqual(v.line, null);
});

t('custom_apps.json unreadable: its error', () => {
    const v = mk().view(status({ customApps: { ok: false, error: 'custom_apps.json: Unexpected end of JSON input' } }));
    assert.strictEqual(v.error, 'custom_apps.json: Unexpected end of JSON input');
});

t('switching asks the service: off for an app that starts by itself, on for one that does not', () => {
    const s = status(), m = mk();
    assert.deepStrictEqual(m.toggle('jap_sysmon', s), { request: { id: 'id1', action: 'autostart', args: { app: 'jap_sysmon', on: false } } });
    const m2 = mk();
    assert.deepStrictEqual(m2.toggle('sys_monitor', s), { request: { id: 'id1', action: 'autostart', args: { app: 'sys_monitor', on: true } } });
    assert.deepStrictEqual(mk().toggle('edrive', s).request.args, { app: 'edrive', on: true }, 'from what it does at the next start');
});

t('a lum app and an unknown one are not switched', () => {
    assert.strictEqual(mk().toggle('odd', status()), null);
    assert.strictEqual(mk().toggle('gone', status()), null);
});

t('a background app: a card first; switch off asks, cancel does not', () => {
    const s = status(), m = mk();
    assert.strictEqual(m.toggle('robertn_waze_cluster', s), null);
    assert.deepStrictEqual(m.view(s).card, { kind: 'background', id: 'robertn_waze_cluster' });
    assert.deepStrictEqual(m.confirmOff(), { request: { id: 'id1', action: 'autostart', args: { app: 'robertn_waze_cluster', on: false } } });
    assert.strictEqual(m.view(s).card, null);
    const m2 = mk();
    m2.toggle('robertn_waze_cluster', s);
    m2.cancel();
    assert.strictEqual(m2.view(s).card, null);
    assert.strictEqual(m2.confirmOff(), null);
});

t('switching a background app on asks at once', () => {
    const s = status({ apps: [{ id: 'warmup', version: '1', now: 'manually', next: 'manually', running: false, rssMb: 0, swapMb: 0 }] });
    assert.deepStrictEqual(mk().toggle('warmup', s).request.args, { app: 'warmup', on: true });
});

t('one request at a time: busy until its answer, then its result on the line', () => {
    const s = status(), m = mk();
    m.toggle('jap_sysmon', s);
    assert.strictEqual(m.toggle('sys_monitor', s), null, 'busy');
    let v = m.view(s);
    assert.strictEqual(v.busy, true);
    assert.deepStrictEqual(v.line, { text: 'Asked the service…', kind: 'busy' });
    v = m.view(status({ last: { id: 'id1', ok: true, message: 'jap_sysmon starts when opened from the next start' } }));
    assert.strictEqual(v.busy, false);
    assert.deepStrictEqual(v.line, { text: 'Done: jap_sysmon starts when opened from the next start', kind: 'ok' });
    assert.ok(m.toggle('sys_monitor', s), 'free again');
});

t('a failed answer, and no answer in 5 s', () => {
    const m = mk();
    m.toggle('jap_sysmon', status());
    assert.deepStrictEqual(m.view(status({ last: { id: 'id1', ok: false, message: 'busy, try again' } })).line,
        { text: 'Failed: busy, try again', kind: 'fail' });
    const m2 = mk();
    m2.toggle('jap_sysmon', status());
    m2.clock.now += 5001;
    assert.deepStrictEqual(m2.view(status()).line, { text: 'Failed: the service did not answer', kind: 'fail' });
});

t('an answer to another request is not ours', () => {
    const m = mk();
    m.toggle('jap_sysmon', status());
    assert.strictEqual(m.view(status({ last: { id: 'other', ok: true, message: 'x' } })).busy, true);
});

t('memory: the current limit picked at first; a pick asked for now or at every start', () => {
    const s = status(), m = mk();
    m.setTab('memory');
    assert.strictEqual(m.view(s).memory.chosen, 1000);
    m.pick(1200);
    const v = m.view(s);
    assert.deepStrictEqual([v.memory.chosen, v.memory.why], [1200, null]);
    assert.deepStrictEqual(m.memory(false, s), { request: { id: 'id1', action: 'memory', args: { mb: 1200, keep: false } } });
    const m2 = mk();
    m2.pick(1300);
    assert.deepStrictEqual(m2.memory(true, s).request.args, { mb: 1300, keep: true });
});

t('memory: a refused pick shows why and asks nothing', () => {
    const s = status(), m = mk();
    m.pick(1500);
    assert.strictEqual(m.view(s).memory.why, 'the head unit would keep under 400 MB free (1595 MB free now)');
    assert.strictEqual(m.memory(true, s), null);
});

t('memory: the BMW default asked; nothing without a memory group', () => {
    assert.deepStrictEqual(mk().memoryDefault(status()), { request: { id: 'id1', action: 'memory_default', args: {} } });
    assert.strictEqual(mk().memoryDefault(status({ memory: null })), null);
    assert.strictEqual(mk().view(status({ memory: null })).memory, null);
});

t('tabs: another tab closes the card; an unknown one is ignored', () => {
    const s = status(), m = mk();
    m.toggle('robertn_waze_cluster', s);
    m.setTab('memory');
    assert.strictEqual(m.tab, 'memory');
    assert.strictEqual(m.view(s).card, null);
    m.setTab('nope');
    assert.strictEqual(m.tab, 'memory');
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
