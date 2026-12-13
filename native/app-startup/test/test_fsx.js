// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { paths } = require('../paths.js');
const { writeAtomic, writeJson, readJson, mkdirp } = require('../fsx.js');

(async () => {
    await test('paths: defaults and STARTUP_* overrides', async () => {
        const d = paths({});
        eq([d.root, d.settings, d.run, d.customApps, d.deployLock, d.cgroup, d.proc, d.group],
            ['/var/opt/app-startup', '/var/opt/app-startup/settings.json', '/dev/shm/app-startup',
                '/var/opt/public/oap/oap_12201/data/custom_apps.json', '/var/opt/mgu-deploy/lock',
                '/sys/fs/cgroup/memory/oap.slice/nodejs.slice', '/proc', 'tm_oap_app']);
        const o = paths({ STARTUP_ROOT: '/r', STARTUP_RUN: '/x', STARTUP_OAP: '/o', STARTUP_CUSTOM_APPS: '/c.json',
            STARTUP_DEPLOY_LOCK: '/l', STARTUP_CGROUP: '/g', STARTUP_PROC: '/p', STARTUP_GROUP: '' });
        eq([o.root, o.settings, o.log, o.run, o.oap, o.customApps, o.deployLock, o.cgroup, o.proc, o.group],
            ['/r', '/r/settings.json', '/r/log', '/x', '/o', '/c.json', '/l', '/g', '/p', '']);
    });
    await test('writeAtomic replaces the file whole, leaves no tmp, sets the mode', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-'));
        const f = path.join(dir, 'a.json');
        fs.writeFileSync(f, 'old');
        writeAtomic(f, 'new\n', { mode: 0o660 });
        eq(fs.readFileSync(f, 'utf8'), 'new\n');
        eq(fs.readdirSync(dir), ['a.json']);
        if (process.platform !== 'win32') eq(fs.statSync(f).mode & 0o777, 0o660);
    });
    await test('writeAtomic: a failed write leaves the old file and no tmp', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-'));
        const f = path.join(dir, 'a.json');
        fs.writeFileSync(f, 'old');
        let threw = false;
        try { writeAtomic(f, 'x', { mode: 0o644, uid: -5, gid: -5 }); } catch (e) { threw = true; }
        if (process.platform !== 'win32') ok(threw, 'a bad owner throws');
        if (threw) { eq(fs.readFileSync(f, 'utf8'), 'old'); eq(fs.readdirSync(dir), ['a.json']); }
    });
    await test('writeJson makes the folder; readJson falls back on missing or bad files', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-'));
        const f = path.join(dir, 'x', 'y', 's.json');
        writeJson(f, { a: 1 });
        eq(readJson(f), { a: 1 });
        eq(readJson(path.join(dir, 'none.json'), 7), 7);
        fs.writeFileSync(path.join(dir, 'bad.json'), '{');
        eq(readJson(path.join(dir, 'bad.json')), null);
        mkdirp(path.join(dir, 'x', 'y'));
    });
    done();
})();
