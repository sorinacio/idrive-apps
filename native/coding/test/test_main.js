// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* `coding_tool.js run` as systemd starts it: the lock, the run dir, SIGTERM while idle and during a job, a clean exit.
 * Linux only (signals, a shell-script hmictl), as root or in a user namespace (`unshare -r`): prepare() wants a
 * root-owned run dir, as on the head unit. */
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { makeDb } = require('./fixture_db.js');

const TOOL = path.join(__dirname, '..', 'coding_tool.js');
function skip(name, why) { console.log('skip ' + name + ' (' + why + ')'); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function until(fn, ms, what) {
    const end = Date.now() + ms;
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out waiting for ' + what);
        await sleep(20);
    }
}
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } }
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

/* How to run it as root: directly when we are root, else in a user namespace, else not at all. */
function launcher() {
    if (process.platform === 'win32') return { why: 'Linux only: SIGTERM, /proc and a shell-script hmictl; the service runs on Linux' };
    if (process.getuid && process.getuid() === 0) return { cmd: process.execPath, pre: [] };
    const u = cp.spawnSync('unshare', ['-r', 'true']);
    if (u.status === 0) return { cmd: 'unshare', pre: ['-r', process.execPath] };
    return { why: 'needs root or `unshare -r`: prepare() wants a root-owned run dir' };
}
/* A root with an hmictl that starts and never answers; it writes its pid next to itself. */
function makeRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-main-'));
    const hmictl = path.join(root, 'hmictl');
    fs.writeFileSync(hmictl, '#!/bin/sh\necho $$ > "$0.pid"\nexec sleep 600\n');
    fs.chmodSync(hmictl, 0o755);
    return { root, hmictl, run: path.join(root, 'run'), lock: path.join(root, 'coding.lock'), status: path.join(root, 'run', 'status.json') };
}
function start(how, r) {
    const env = Object.assign({}, process.env, { CODING_ROOT: r.root, CODING_RUN: r.run, CODING_LOCK: r.lock, CODING_GROUP: '', CODING_HMICTL: r.hmictl });
    const child = cp.spawn(how.cmd, how.pre.concat([TOOL, 'run']), { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    child.stdout.on('data', (d) => out.push(String(d)));
    child.stderr.on('data', (d) => out.push(String(d)));
    const exited = new Promise((res) => child.on('exit', (code, signal) => res({ code, signal })));
    return { child, out, exited };
}
function within(p, ms) { return Promise.race([p, sleep(ms).then(() => null)]); }

(async () => {
    const how = launcher();
    if (how.why) {
        skip('coding_tool.js run: SIGTERM while idle', how.why);
        skip('coding_tool.js run: SIGTERM during a job', how.why);
        done();
        return;
    }
    await test('coding_tool.js run: SIGTERM while idle exits at once, removes status.json and the lock', async () => {
        const r = makeRoot();
        const s = start(how, r);
        try {
            await until(() => readJson(r.status), 10000, 'status.json');
            await sleep(300);   /* the SIGTERM handler is set right after the first status write */
            eq(fs.readFileSync(r.lock, 'utf8').trim(), String(s.child.pid));
            eq(readJson(r.status).busy, false);
            s.child.kill('SIGTERM');
            const e = await within(s.exited, 5000);
            ok(e, 'still running 5 s after SIGTERM: ' + s.out.join(''));
            eq(e, { code: 0, signal: null });
            ok(!fs.existsSync(r.status), 'status.json is left: the app would show a running service');
            ok(!fs.existsSync(r.lock), 'the lock is left');
        } finally {
            if (s.child.exitCode === null) s.child.kill('SIGKILL');
        }
    });
    await test('coding_tool.js run: SIGTERM during a job waits for it, then exits; its hmictl is stopped', async () => {
        const r = makeRoot();
        makeDb(path.join(r.root, 'db'));
        fs.mkdirSync(path.join(r.root, 'state'));
        fs.writeFileSync(path.join(r.root, 'state', '63.json'), JSON.stringify({ addr: 0x63, name: 'HU_MGU', btld: '00003F36' }));
        const pending = path.join(r.root, 'state', 'pending_verify.json');
        fs.writeFileSync(pending, JSON.stringify({ addr: 0x63, at: '2026-12-12T10:00:00.000Z',
            verify: { kind: 'code', changes: [], cafds: [{ id: '00003E52', version: '008_010_128' }] } }));
        const s = start(how, r);
        let hmictlPid = null;
        try {
            /* the check after a reboot runs at the first step; its hmictl never answers, so its read waits 6 s */
            await until(() => { const st = readJson(r.status); return st && st.busy && st.job && st.job.id === 'boot'; }, 10000, 'the boot check');
            hmictlPid = Number(await until(() => { try { return fs.readFileSync(r.hmictl + '.pid', 'utf8').trim(); } catch (e) { return null; } }, 5000, 'hmictl'));
            s.child.kill('SIGTERM');
            eq(await within(s.exited, 1000), null, 'it exited in the middle of the job');
            ok(fs.existsSync(path.join(r.root, 'state', 'job.json')), 'the job marker is gone during the job');
            const e = await within(s.exited, 20000);
            ok(e, 'still running 20 s after SIGTERM: ' + s.out.join(''));
            eq(e, { code: 0, signal: null });
            const out = s.out.join('');
            ok(/stopping once the job in progress has ended/.test(out), out);
            ok(!fs.existsSync(r.status), 'status.json is left after a clean exit');
            ok(!fs.existsSync(r.lock), 'the lock is left');
            ok(!fs.existsSync(path.join(r.root, 'state', 'job.json')), 'the job marker is left after the job ended');
            ok(fs.existsSync(pending), 'a check that could not read the module stays pending');
            const logs = fs.readdirSync(path.join(r.root, 'log')).filter((f) => /-verify\.txt$/.test(f));
            eq(logs.length, 1);
            const text = fs.readFileSync(path.join(r.root, 'log', logs[0]), 'utf8');
            ok(/failed: .*could not read the module/.test(text), text);
            ok(!/the service stopped/.test(text), 'exiting() ran during the job: ' + text);
            await until(() => !alive(hmictlPid), 5000, 'the job\'s hmictl to stop');
        } finally {
            if (s.child.exitCode === null) s.child.kill('SIGKILL');
            if (hmictlPid && alive(hmictlPid)) { try { process.kill(hmictlPid, 'SIGKILL'); } catch (e) { /* gone */ } }
        }
    });
    done();
})();
