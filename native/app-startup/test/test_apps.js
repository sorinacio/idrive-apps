// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const apps = require('../apps.js');

const FILE = {
    jap_sysmon: { '-enabled': 'true', '-allowed': 'true', '-appStartType': 'autostart', '-userLoginRequired': 'false', '-updateMechanism': 'PLATFORM' },
    sys_monitor: { '-enabled': 'true', '-allowed': 'true', '-appStartType': 'manually', '-userLoginRequired': 'false', '-updateMechanism': 'PLATFORM' },
    odd: { '-appStartType': 'lum' },
    bare: { '-enabled': 'true' }
};
function setup(content) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-apps-'));
    const p = { customApps: path.join(dir, 'data', 'custom_apps.json'), deployLock: path.join(dir, 'lock'), oap: path.join(dir, 'oap') };
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(p.customApps, content === undefined ? JSON.stringify(FILE, null, 2) + '\n' : content, { mode: 0o660 });
    fs.chmodSync(p.customApps, 0o660);   /* whatever the umask */
    [[12245, { name: 'jap_sysmon', version: '1.0.6', mguAppStartType: 'autostart' }], [12221, { name: 'sys_monitor', version: '1.0.9' }],
        [12230, { name: 'robertn_waze_cluster', version: '0.6.26', mguAppStartType: 'autostart' }]].forEach((a) => {
        if (!fs.existsSync(p.oap)) fs.mkdirSync(p.oap);
        fs.mkdirSync(path.join(p.oap, 'oap_' + a[0]));
        fs.mkdirSync(path.join(p.oap, 'oap_' + a[0], 'source'));
        fs.writeFileSync(path.join(p.oap, 'oap_' + a[0], 'source', 'package.json'), JSON.stringify(a[1]));
    });
    fs.mkdirSync(path.join(p.oap, 'oap_12201'));
    fs.mkdirSync(path.join(p.oap, 'not_an_app'));
    return p;
}
const lockOpts = { pid: 4242, readBootId: () => 'b', kill: () => true, stepMs: 5, timeoutMs: 50 };

(async () => {
    await test('readCustomApps: the map, or why not', async () => {
        const p = setup();
        eq(apps.readCustomApps(p.customApps), { ok: true, apps: FILE });
        ok(/no /.test(apps.readCustomApps(p.customApps + '.none').error));
        fs.writeFileSync(p.customApps, '{');
        ok(/not valid JSON/.test(apps.readCustomApps(p.customApps).error));
        fs.writeFileSync(p.customApps, '[]');
        ok(/not an object/.test(apps.readCustomApps(p.customApps).error));
    });
    await test('startOf: the three types; missing or unknown reads as manually', async () => {
        eq([FILE.jap_sysmon, FILE.sys_monitor, FILE.odd, FILE.bare, { '-appStartType': 'weird' }, null].map(apps.startOf),
            ['autostart', 'manually', 'lum', 'manually', 'manually', 'manually']);
    });
    await test('appIndex: name -> uid, version and its own default', async () => {
        const p = setup();
        eq(apps.appIndex(p.oap), {
            jap_sysmon: { uid: 12245, version: '1.0.6', def: 'autostart' },
            sys_monitor: { uid: 12221, version: '1.0.9', def: 'manually' },
            robertn_waze_cluster: { uid: 12230, version: '0.6.26', def: 'autostart' } });
        eq(apps.appIndex(p.oap + '-none'), {});
    });
    await test('choose keeps a choice only when it differs from the default', async () => {
        const s0 = { autostart: {}, memory_mb: 1200 };
        const s1 = apps.choose(s0, 'jap_sysmon', 'manually', 'autostart');
        eq(s1, { autostart: { jap_sysmon: 'manually' }, memory_mb: 1200 });
        eq(s0, { autostart: {}, memory_mb: 1200 });
        eq(apps.choose(s1, 'jap_sysmon', 'autostart', 'autostart'), { autostart: {}, memory_mb: 1200 });
    });
    await test('drift: saved choices that differ, never lum, never a missing app', async () => {
        eq(apps.drift(FILE, { jap_sysmon: 'manually', sys_monitor: 'manually', odd: 'autostart', gone: 'manually', bare: 'autostart' }),
            [{ id: 'bare', from: 'manually', to: 'autostart' }, { id: 'jap_sysmon', from: 'autostart', to: 'manually' }]);
        eq(apps.drift(FILE, {}), []);
    });
    await test('applyStartTypes changes one key, keeps the rest, the format, owner and mode; releases the lock', async () => {
        const p = setup();
        const r = await apps.applyStartTypes(p, { jap_sysmon: 'manually', odd: 'autostart', gone: 'autostart', sys_monitor: 'manually' }, { lockOpts });
        eq(r, { ok: true, changed: ['jap_sysmon'] });
        const want = JSON.parse(JSON.stringify(FILE));
        want.jap_sysmon['-appStartType'] = 'manually';
        eq(fs.readFileSync(p.customApps, 'utf8'), JSON.stringify(want, null, 2) + '\n');
        eq(Object.keys(JSON.parse(fs.readFileSync(p.customApps, 'utf8')).jap_sysmon), Object.keys(FILE.jap_sysmon));
        if (process.platform !== 'win32') eq(fs.statSync(p.customApps).mode & 0o777, 0o660);
        eq(fs.existsSync(p.deployLock), false);
        eq(fs.readdirSync(path.dirname(p.customApps)), ['custom_apps.json']);
    });
    await test('applyStartTypes: nothing to change writes nothing; a busy lock writes nothing', async () => {
        const p = setup();
        const before = fs.statSync(p.customApps).mtimeMs;
        eq(await apps.applyStartTypes(p, { sys_monitor: 'manually' }, { lockOpts }), { ok: true, changed: [] });
        eq(fs.statSync(p.customApps).mtimeMs, before);
        fs.writeFileSync(p.deployLock, '777 b\n');
        const r = await apps.applyStartTypes(p, { jap_sysmon: 'manually' }, { lockOpts });
        eq(r.ok, false);
        ok(/mgu-deploy is busy/.test(r.error));
        eq(apps.readCustomApps(p.customApps).apps.jap_sysmon['-appStartType'], 'autostart');
    });
    await test('applyStartTypes: a broken file is not written', async () => {
        const p = setup('{');
        const r = await apps.applyStartTypes(p, { jap_sysmon: 'manually' }, { lockOpts });
        eq(r.ok, false);
        eq(fs.readFileSync(p.customApps, 'utf8'), '{');
        eq(fs.existsSync(p.deployLock), false);
    });
    done();
})();
