// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const lock = require('../deploylock.js');

const BOOT = 'boot-a';
function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-lock-'));
    return path.join(dir, 'lock');
}
const live = (pids) => (pid) => { if (pids.indexOf(pid) < 0) { const e = new Error('no such process'); e.code = 'ESRCH'; throw e; } };
const opts = (o) => Object.assign({ pid: 4242, readBootId: () => BOOT, kill: live([4242]), stepMs: 10, timeoutMs: 200 }, o || {});

(async () => {
    await test('a free lock is taken, written as mgu-deploy writes it, and released', async () => {
        const f = setup();
        eq(await lock.acquire(f, opts()), true);
        eq(fs.readFileSync(f, 'utf8'), '4242 boot-a\n');
        eq(fs.readdirSync(path.dirname(f)), ['lock']);
        lock.release(f, opts());
        eq(fs.existsSync(f), false);
    });
    await test('a live holder of this boot: waits, then gives up at the timeout; the lock stays', async () => {
        const f = setup();
        fs.writeFileSync(f, '777 boot-a\n');
        const t0 = Date.now();
        eq(await lock.acquire(f, opts({ kill: live([4242, 777]) })), false);
        ok(Date.now() - t0 >= 150, 'it waited');
        eq(fs.readFileSync(f, 'utf8'), '777 boot-a\n');
        eq(fs.readdirSync(path.dirname(f)), ['lock']);
    });
    await test('a holder that frees the lock while we wait: taken', async () => {
        const f = setup();
        fs.writeFileSync(f, '777 boot-a\n');
        setTimeout(() => fs.unlinkSync(f), 40);
        eq(await lock.acquire(f, opts({ kill: live([4242, 777]) })), true);
        eq(fs.readFileSync(f, 'utf8'), '4242 boot-a\n');
    });
    await test('stale: a dead pid, or another boot, is broken and taken; no .break left', async () => {
        for (const held of ['777 boot-a\n', '4242x boot-a\n', '777 boot-b\n']) {
            const f = setup();
            fs.writeFileSync(f, held);
            eq(await lock.acquire(f, opts({ kill: live([4242, 777].filter(() => held.indexOf('boot-b') >= 0)) })), true, held);
            eq(fs.readFileSync(f, 'utf8'), '4242 boot-a\n');
            eq(fs.readdirSync(path.dirname(f)), ['lock']);
        }
    });
    await test('another breaker at work (.break present): not broken by us; timeout', async () => {
        const f = setup();
        fs.writeFileSync(f, '777 boot-a\n');
        fs.writeFileSync(f + '.break', '999 boot-a\n');
        eq(await lock.acquire(f, opts()), false);
        eq(fs.readFileSync(f, 'utf8'), '777 boot-a\n');
    });
    await test('release leaves a lock someone else holds', async () => {
        const f = setup();
        fs.writeFileSync(f, '777 boot-a\n');
        lock.release(f, opts());
        eq(fs.readFileSync(f, 'utf8'), '777 boot-a\n');
    });
    done();
})();
