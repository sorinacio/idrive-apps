// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { prepareRun, main } = require('../app_startup.js');

(async () => {
    await test('prepareRun: no group in /etc/group leaves the run dir root-only and says so', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-entry-'));
        const p = { root: path.join(dir, 'root'), log: path.join(dir, 'root', 'log'), run: path.join(dir, 'run'), group: 'no_such_group' };
        const said = [];
        const calls = [];
        const fake = { chownSync: (f, u, g) => calls.push(['chown', u, g]), chmodSync: (f, m) => calls.push(['chmod', m]),
            lstatSync: (f) => Object.assign(fs.lstatSync(f), { uid: 0 }), mkdirSync: fs.mkdirSync, unlinkSync: fs.unlinkSync, renameSync: fs.renameSync };
        eq(prepareRun(p, { fs: fake, error: (l) => said.push(l), groupId: () => null }), false);
        ok(fs.statSync(p.run).isDirectory());
        ok(said.some((l) => /root-only/.test(l)));
        ok(calls.some((c) => c[0] === 'chmod' && c[1] === 0o700));
    });
    await test('prepareRun: with the group, root:<gid> 2770', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-entry-'));
        const p = { root: path.join(dir, 'root'), log: path.join(dir, 'root', 'log'), run: path.join(dir, 'run'), group: 'tm_oap_app' };
        const calls = [];
        const fake = { chownSync: (f, u, g) => calls.push(['chown', f, u, g]), chmodSync: (f, m) => calls.push(['chmod', f, m]),
            lstatSync: (f) => Object.assign(fs.lstatSync(f), { uid: 0 }), mkdirSync: fs.mkdirSync, unlinkSync: fs.unlinkSync, renameSync: fs.renameSync };
        eq(prepareRun(p, { fs: fake, error: () => {}, groupId: () => 1234 }), true);
        ok(calls.some((c) => c[0] === 'chown' && c[1] === p.run && c[2] === 0 && c[3] === 1234));
        ok(calls.some((c) => c[0] === 'chmod' && c[1] === p.run && c[2] === 0o2770));
    });
    await test('main: usage for an unknown command; boot runs the service boot', async () => {
        let booted = 0;
        eq(await main(['what'], { error: () => {}, service: () => ({ boot: async () => { booted++; } }) }), 2);
        eq(await main(['boot'], { service: () => ({ boot: async () => { booted++; } }) }), 0);
        eq(booted, 1);
    });
    done();
})();
