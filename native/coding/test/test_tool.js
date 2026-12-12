// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* coding_tool.js: the lock, the run dir, the loop (stop between jobs, the check after a reboot), the unit. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { setup, until } = require('./rig.js');
const tool = require('../coding_tool.js');
const { mkdirp } = require('../fsx.js');

const WIN = process.platform === 'win32';
function skip(name, why) { console.log('skip ' + name + ' (' + why + ')'); }
function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'coding-tool-')); }
const OURS = '/usr/bin/node\0--max-old-space-size=160\0/var/opt/coding/current/coding_tool.js\0run\0';

/* A fake fs over the real one: chown and chmod are recorded, and lstat says root owns what it sees (the tests do not
 * run as root) unless `lie(look)` says otherwise for that look. */
function fakeFs(lie) {
    const calls = [];
    let looks = 0;
    const f = Object.assign({}, fs, {
        chownSync: (p, u, g) => calls.push(['chown', p, u, g]),
        chmodSync: (p, m) => calls.push(['chmod', p, m]),
        lstatSync: (p) => {
            const s = fs.lstatSync(p);
            looks++;
            return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { uid: 0 }, lie ? lie(looks) : {});
        }
    });
    return { f, calls };
}
/* F10: what prepare() chmods before the run dir: the root, state and backups 0755 (the app reads them), the log 0750. */
function DIRS(p) { return [['chmod', p.root, 0o755], ['chmod', p.state, 0o755], ['chmod', p.backups, 0o755], ['chmod', p.log, 0o750]]; }
function runPaths(dir) { return { root: path.join(dir, 'root'), state: path.join(dir, 'root', 'state'), backups: path.join(dir, 'root', 'backups'),
    log: path.join(dir, 'root', 'log'), run: path.join(dir, 'run'), group: 'tm_oap_app' }; }

(async () => {
    /* The lock */
    await test('lock: a free lock is taken, with our pid in it from the start', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        eq(await tool.lock(file, { pid: 4100, proc: () => null, retryMs: 1 }), true);
        eq(fs.readFileSync(file, 'utf8'), '4100');
        eq(fs.readdirSync(dir), ['coding.lock']);
    });
    await test('lock: a live coding_tool holds it', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        fs.writeFileSync(file, '4242');
        const asked = [];
        eq(await tool.lock(file, { pid: 4100, proc: (pid) => { asked.push(pid); return pid === 4242 ? OURS : null; }, retryMs: 1 }), false);
        eq(fs.readFileSync(file, 'utf8'), '4242');
        eq(asked, [4242]);
    });
    await test('lock: a dead pid is stale and replaced', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        fs.writeFileSync(file, '4242');
        eq(await tool.lock(file, { pid: 4100, proc: () => null, retryMs: 1 }), true);
        eq(fs.readFileSync(file, 'utf8'), '4100');
        eq(fs.readdirSync(dir), ['coding.lock']);
    });
    await test('lock: a pid reused by another program is stale', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        fs.writeFileSync(file, '4242');
        eq(await tool.lock(file, { pid: 4100, proc: () => '/usr/sbin/sshd\0-D\0', retryMs: 1 }), true);
        eq(fs.readFileSync(file, 'utf8'), '4100');
    });
    await test('lock: an empty or unreadable lock counts as held, after 3 retries', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        fs.writeFileSync(file, '');
        let asked = 0;
        const t0 = Date.now();
        eq(await tool.lock(file, { pid: 4100, proc: () => { asked++; return null; }, retryMs: 30 }), false);
        ok(Date.now() - t0 >= 85, 'it did not wait between the tries');
        eq([fs.readFileSync(file, 'utf8'), asked], ['', 0]);
        fs.writeFileSync(file, 'garbage');
        eq(await tool.lock(file, { pid: 4100, proc: () => null, retryMs: 1 }), false);
        eq(fs.readFileSync(file, 'utf8'), 'garbage');
    });
    await test('lock: an empty lock that gets written while we wait is read again', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        fs.writeFileSync(file, '');
        setTimeout(() => fs.writeFileSync(file, '4242'), 20);
        eq(await tool.lock(file, { pid: 4100, proc: (pid) => (pid === 4242 ? OURS : null), retryMs: 40 }), false);
    });
    await test('lock: without /proc, kill(pid, 0) decides', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        fs.writeFileSync(file, '4242');
        const gone = (pid) => { const e = new Error('ESRCH'); e.code = 'ESRCH'; throw e; };
        eq(await tool.lock(file, { pid: 4100, proc: () => undefined, kill: () => true, retryMs: 1 }), false);
        eq(await tool.lock(file, { pid: 4100, proc: () => undefined, kill: gone, retryMs: 1 }), true);
        eq(fs.readFileSync(file, 'utf8'), '4100');
    });

    /* The run dir */
    await test('prepare: a new run dir is root:group 2770', async () => {
        const p = runPaths(tmpdir());
        const { f, calls } = fakeFs();
        tool.prepare(p, { fs: f, groupId: (g) => (g === 'tm_oap_app' ? 1234 : null) });
        ok(fs.lstatSync(p.run).isDirectory());
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 1234], ['chmod', p.run, 0o2770]]));
        [p.root, p.state, p.backups, p.log].forEach((d) => ok(fs.statSync(d).isDirectory(), d));
    });
    await test('prepare: a root-owned run dir is kept', async () => {
        const p = runPaths(tmpdir());
        fs.mkdirSync(p.run);
        fs.writeFileSync(path.join(p.run, 'status.json'), '{}');
        const { f, calls } = fakeFs();
        tool.prepare(p, { fs: f, groupId: () => 1234 });
        ok(fs.existsSync(path.join(p.run, 'status.json')));
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 1234], ['chmod', p.run, 0o2770]]));
    });
    await test('prepare: a file in place of the run dir is removed, then the dir made', async () => {
        const p = runPaths(tmpdir());
        fs.writeFileSync(p.run, 'planted');
        const { f, calls } = fakeFs();
        tool.prepare(p, { fs: f, groupId: () => 1234, error: () => {} });
        ok(fs.lstatSync(p.run).isDirectory());
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 1234], ['chmod', p.run, 0o2770]]));
    });
    await test('prepare: a symlink in place of the run dir is removed, its target untouched', async () => {
        if (WIN) return skip('prepare with a real symlink', 'symlinks need privilege on Windows; the simulated case below runs instead');
        const dir = tmpdir(), p = runPaths(dir);
        const victim = path.join(dir, 'etc');
        fs.mkdirSync(victim);
        fs.chmodSync(victim, 0o755);
        fs.writeFileSync(path.join(victim, 'passwd'), 'root');
        fs.symlinkSync(victim, p.run);
        const { f, calls } = fakeFs();
        tool.prepare(p, { fs: f, groupId: () => 1234, error: () => {} });
        ok(fs.lstatSync(p.run).isDirectory() && !fs.lstatSync(p.run).isSymbolicLink());
        eq(fs.readdirSync(p.run), []);
        eq([fs.readFileSync(path.join(victim, 'passwd'), 'utf8'), fs.statSync(victim).mode & 0o7777], ['root', 0o755]);
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 1234], ['chmod', p.run, 0o2770]]));
    });
    await test('prepare: a symlink in place of the run dir is removed (simulated lstat)', async () => {
        const p = runPaths(tmpdir());
        fs.writeFileSync(p.run, 'a link, says lstat');
        const { f, calls } = fakeFs((look) => (look === 1 ? { mode: 0o120777 } : {}));
        tool.prepare(p, { fs: f, groupId: () => 1234, error: () => {} });
        ok(fs.lstatSync(p.run).isDirectory());
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 1234], ['chmod', p.run, 0o2770]]));
    });
    await test('prepare: a run dir another user owns is moved aside and made again', async () => {
        const p = runPaths(tmpdir());
        fs.mkdirSync(p.run);
        fs.writeFileSync(path.join(p.run, 'status.json.1.tmp'), 'planted');
        const { f, calls } = fakeFs((look) => (look === 1 ? { uid: 1000 } : {}));
        const said = [];
        tool.prepare(p, { fs: f, groupId: () => 1234, error: (l) => said.push(l) });
        eq(fs.readdirSync(p.run), []);
        const aside = fs.readdirSync(path.dirname(p.run)).filter((x) => /^run\.bad\.\d+$/.test(x));
        eq(aside.length, 1);
        ok(fs.existsSync(path.join(path.dirname(p.run), aside[0], 'status.json.1.tmp')));
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 1234], ['chmod', p.run, 0o2770]]));
        ok(said.length >= 1);
    });
    await test('prepare: no group means root-only 0700 and a clear error, never 0777', async () => {
        const p = runPaths(tmpdir());
        const { f, calls } = fakeFs();
        const said = [];
        tool.prepare(p, { fs: f, groupId: () => null, error: (l) => said.push(l) });
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 0], ['chmod', p.run, 0o700]]));
        ok(said.some((l) => /tm_oap_app/.test(l) && /0700/.test(l)), JSON.stringify(said));
    });
    await test('F10: prepare sets the root, state and backups to 0755 and the log to 0750; their files keep their modes', async () => {
        const p = runPaths(tmpdir());
        const db = path.join(p.root, 'db');
        [p.state, p.backups, p.log, db].forEach((d) => mkdirp(d));
        const files = [[path.join(db, 'keys.json'), 0o600], [path.join(p.backups, 'index.json'), 0o644],
            [path.join(p.backups, 'b.json'), 0o600], [path.join(p.state, 'car.json'), 0o644]];
        files.forEach((x) => { fs.writeFileSync(x[0], '{}', { mode: x[1] }); fs.chmodSync(x[0], x[1]); });
        [p.root, p.state, p.backups, p.log].forEach((d) => fs.chmodSync(d, 0o700));
        const { f, calls } = fakeFs();
        f.chmodSync = (q, m) => { calls.push(['chmod', q, m]); if (q !== p.run) fs.chmodSync(q, m); };
        tool.prepare(p, { fs: f, groupId: () => 1234 });
        eq(calls, DIRS(p).concat([['chown', p.run, 0, 1234], ['chmod', p.run, 0o2770]]));
        if (WIN) return skip('F10 modes on disk', 'POSIX modes are Linux-only here');
        eq([p.root, p.state, p.backups, p.log].map((d) => fs.statSync(d).mode & 0o7777), [0o755, 0o755, 0o755, 0o750]);
        eq(files.map((x) => fs.statSync(x[0]).mode & 0o777), files.map((x) => x[1]));
    });
    await test('prepare: the group is read from /etc/group', () => {
        const text = 'root:x:0:\ntm_oap_app:x:1234:a,b\nother:x:5:\n';
        eq(tool.groupId('tm_oap_app', () => text), 1234);
        eq(tool.groupId('nope', () => text), null);
        eq(tool.groupId('', () => text), null);
        eq(tool.groupId('tm_oap_app', () => { throw new Error('ENOENT'); }), null);
    });

    /* The loop */
    await test('stop with no job: exit at once', async () => {
        const s = setup();
        const exits = [];
        const svc = tool.serve(s.r, { exit: (c) => exits.push(c), setInterval: () => null, journal: () => {} });
        ok(fs.existsSync(path.join(s.p.run, 'status.json')));
        svc.stop();
        eq(exits, [0]);
        ok(!fs.existsSync(path.join(s.p.run, 'status.json')), 'B3: the app must see the service as not running');
    });
    await test('stop during a job: the job finishes, then the service exits; a second stop changes nothing', async () => {
        let svc = null;
        const s = setup({ onIdle: () => svc.idle() });
        const exits = [];
        svc = tool.serve(s.r, { exit: (c) => exits.push(c), setInterval: () => null, journal: () => {} });
        s.ask({ id: 's1', action: 'scan', args: { full: true } });
        const step = svc.step();
        await until(() => s.r.busy());
        svc.stop();
        svc.stop();
        eq(exits, []);
        await step;
        eq(exits, [0]);
        eq([s.r.status().busy, s.r.status().last.id, s.r.status().last.ok], [false, 's1', true]);
        ok(!fs.existsSync(path.join(s.p.run, 'status.json')), 'B3: status.json is removed on a clean exit');
        ok(fs.readdirSync(s.p.log).some((x) => /-scan\.txt$/.test(x)));
        s.ask({ id: 's2', action: 'scan', args: { full: true } });
        await svc.step();
        ok(fs.existsSync(path.join(s.p.run, 'request')), 'a job started while stopping');
    });
    await test('no pending check: no transport is created', async () => {
        const s = setup();
        const svc = tool.serve(s.r, { exit: () => {}, setInterval: () => null, journal: () => {} });
        await svc.step();
        await svc.step();
        eq(s.box.spawns, 0);
    });
    await test('the check after a reboot is retried until the module answers', async () => {
        const s = setup();
        s.ask({ id: 'v0', action: 'scan', args: { full: true } });
        await s.r.tick();
        const file = path.join(s.p.state, 'pending_verify.json');
        fs.writeFileSync(file, JSON.stringify({ addr: 0x40, at: '2026-12-12T10:00:00.000Z', verify: { kind: 'code', changes: [] } }));
        let clock = 1000000;
        s.box.dead = true;
        const svc = tool.serve(s.r, { exit: () => {}, setInterval: () => null, journal: () => {}, clock: () => clock });
        await svc.step();
        eq([s.status().last.id, s.status().boot.ok, /could not read the module/.test(s.status().boot.message)], ['v0', false, true]);   // B2
        ok(fs.existsSync(file));
        const spawns = s.box.spawns;
        clock += 19000;
        await svc.step();
        eq(s.box.spawns, spawns, 'retried before 20 s');
        s.ask({ id: 'v1', action: 'backup', args: { addr: 0x40 } });
        s.box.dead = false;
        clock += 1000;
        await svc.step();
        eq([s.status().last.id, s.status().last.ok], ['v1', true], 'the app\'s request did not come first');
        ok(fs.existsSync(file));
        await svc.step();
        eq(s.status().last.id, 'v1', 'B2: the check replaced the app\'s result');
        eq([s.status().boot.ok, s.status().boot.message, s.status().boot.tries], [true, 'verified after the reboot', 2]);
        ok(!fs.existsSync(file));
        const after = s.box.spawns;
        clock += 60000;
        await svc.step();
        eq(s.box.spawns, after);
    });
    await test('the check after a reboot is given up after 10 minutes', async () => {
        const s = setup();
        s.ask({ id: 'w0', action: 'scan', args: { full: true } });
        await s.r.tick();
        const file = path.join(s.p.state, 'pending_verify.json');
        fs.writeFileSync(file, JSON.stringify({ addr: 0x40, at: 'x', verify: { kind: 'code', changes: [] } }));
        let clock = 0;
        s.box.dead = true;
        const svc = tool.serve(s.r, { exit: () => {}, setInterval: () => null, journal: () => {}, clock: () => clock });
        await svc.step();
        const tries = () => s.box.spawns;
        const first = tries();
        clock = 10 * 60 * 1000 + 1;
        await svc.step();
        eq(tries(), first);
        ok(fs.existsSync(file));
    });

    /* Final fix */
    const HU_OK = { patch: { 0x63: { refuse: false, silentAfterReset: 0 } } };
    const HU_ON = [{ did: '3000', start: 0, end: 0, mask: 4, hex: '01' }];
    const quiet = (clock) => ({ exit: () => {}, setInterval: () => null, journal: () => {}, clock });
    await test('B1: the review\'s probe: a head-unit coding while the boot check is retried is refused; nothing reaches 0x63 but reads', async () => {
        for (const spoil of [null, (s) => { s.mods[0x63].pages['3000'][7] ^= 0xff; }]) {
            const s = setup({ car: HU_OK, bootId: () => 'boot-2' });
            s.ask({ id: 'sc', action: 'scan', args: { full: true } });
            await s.r.tick();
            const file = path.join(s.p.state, 'pending_verify.json');
            fs.writeFileSync(file, JSON.stringify({ addr: 0x63, at: 'earlier', verify: { kind: 'code', changes: [] } }));
            let clock = 1e6;
            s.box.dead = true;
            const svc = tool.serve(s.r, quiet(() => clock));
            await svc.step();
            ok(/could not read the module/.test(s.status().boot.message), JSON.stringify(s.status().boot));
            s.box.dead = false;
            s.ask({ id: 'r1', action: 'code', args: { addr: 0x63, changes: HU_ON, critical_confirmed: true } });
            await svc.step();
            eq(s.status().last, { id: 'r1', action: 'code', ok: false, message: 'a check of the head unit is pending (it runs after its reboot); nothing was written' });
            eq(JSON.parse(fs.readFileSync(file)).at, 'earlier');
            if (spoil) spoil(s);
            clock += 20000;
            await svc.step();
            eq(s.status().last.id, 'r1', 'the boot check replaced the app\'s result');
            ok(!s.car.log.some((l) => /^63 (10|27|2e|31|11)/.test(l)), s.car.log.filter((l) => /^63 /.test(l)).join(' | '));
        }
    });
    await test('B1: after a job returns pending, the boot retries stop and every request is refused', async () => {
        const s = setup({ bootId: () => 'boot-2' });
        s.ask({ id: 'sc', action: 'scan', args: { full: true } });
        await s.r.tick();
        const file = path.join(s.p.state, 'pending_verify.json');
        fs.writeFileSync(file, JSON.stringify({ addr: 0x40, at: 'earlier', verify: { kind: 'code', changes: [] } }));
        let clock = 1e6;
        s.box.dead = true;
        const svc = tool.serve(s.r, quiet(() => clock));
        await svc.step();
        eq(s.status().boot.tries, 1);
        s.box.dead = false;
        const jobs = require('../jobs.js');
        const orig = jobs.code;   // a head-unit job that ended with its 11 01 (the real one is refused while the file is there)
        jobs.code = async () => ({ ok: true, pending: true, message: 'HU_MGU: restarting the head unit; the check finishes after the reboot' });
        try {
            s.ask({ id: 'r1', action: 'code', args: { addr: 0x63, changes: HU_ON } });
            await svc.step();
        } finally { jobs.code = orig; }
        eq(s.status().last.ok, true);
        const spawns = s.box.spawns;
        clock += 20000;
        await svc.step();
        clock += 20000;
        await svc.step();
        eq([s.box.spawns, s.status().boot.tries], [spawns, 1], 'the boot check was retried');
        s.ask({ id: 'r2', action: 'backup', args: { addr: 0x40 } });
        await svc.step();
        eq(s.status().last, { id: 'r2', action: 'backup', ok: false, message: 'the head unit is restarting' });
        eq(s.box.spawns, spawns);
        ok(fs.existsSync(file));
    });
    await test('B2: only a read failure is retried; a check that cannot run, or one waiting for the reboot, ends the retries', async () => {
        for (const pend of [{ addr: 0x29, at: 'x', verify: { kind: 'code', changes: [] } },
            { addr: 0x40, at: 'x', boot_id: 'boot-1', verify: { kind: 'code', changes: [] } }]) {
            const s = setup({ bootId: () => 'boot-1' });
            s.ask({ id: 'sc', action: 'scan', args: { full: true } });
            await s.r.tick();
            fs.writeFileSync(path.join(s.p.state, 'pending_verify.json'), JSON.stringify(pend));
            let clock = 1e6;
            const svc = tool.serve(s.r, quiet(() => clock));
            await svc.step();
            eq([s.status().boot.ok, s.status().boot.tries], [false, 1], JSON.stringify(s.status().boot));
            const spawns = s.box.spawns;
            clock += 20000;
            await svc.step();
            eq([s.box.spawns, s.status().boot.tries], [spawns, 1]);
            eq(s.status().last.id, 'sc');
        }
    });
    await test('B4: a stop during restore all ends it before the next module; the head unit is not restored', async () => {
        let svc = null;
        const s = setup({ car: HU_OK, bootId: () => 'boot-1', onIdle: () => svc.idle(), stopping: () => !!(svc && svc.stopping()) });
        s.ask({ id: 'sc', action: 'scan', args: { full: true } });
        await s.r.tick();
        s.mods[0x40].pages['3510'][11] = 0x9b;   // both differ from their baselines
        s.mods[0x63].pages['3000'][0] = 0xdc;
        const exits = [];
        svc = tool.serve(s.r, { exit: (c) => exits.push(c), setInterval: () => null, journal: () => {} });
        s.ask({ id: 'ra', action: 'restore_all', args: { critical_confirmed: true } });
        s.car.log.length = 0;
        const step = svc.step();
        await until(() => s.car.log.some((l) => /^40 2e/.test(l)));
        svc.stop();
        await step;
        eq(exits, [0]);
        eq(s.r.status().last, { id: 'ra', action: 'restore_all', ok: false, message: '1 module(s) restored; 63: not restored: the service was stopping' });
        ok(!s.car.log.some((l) => /^63 /.test(l)), s.car.log.filter((l) => /^63 /.test(l)).join(' | '));
        eq(s.mods[0x40].pages['3510'][11], 0xbb);
    });
    await test('B5: the lock leaves no tmp file when writing it fails', async () => {
        const dir = tmpdir(), file = path.join(dir, 'coding.lock');
        const real = fs.writeFileSync;
        fs.writeFileSync = function (f) {
            if (!/\.tmp$/.test(String(f))) return real.apply(fs, arguments);
            real.call(fs, f, '');   // created, then the disk is full
            const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e;
        };
        let err = null;
        try { await tool.lock(file, { pid: 4100, proc: () => null, retryMs: 1 }); } catch (e) { err = e; } finally { fs.writeFileSync = real; }
        ok(err && err.code === 'ENOSPC', String(err));
        eq(fs.readdirSync(dir), []);
    });

    /* The unit */
    await test('the unit waits for a job to end, has room for a scan, and restarts', () => {
        const unit = fs.readFileSync(path.join(__dirname, '..', 'systemd', 'coding.service'), 'utf8');
        const has = (line) => ok(unit.split(/\r?\n/).indexOf(line) >= 0, 'missing ' + line);   /* a CRLF checkout too */
        has('ExecStart=/usr/bin/node --max-old-space-size=160 /var/opt/coding/current/coding_tool.js run');
        has('Restart=always');
        has('TimeoutStopSec=600');
        has('KillMode=mixed');
        has('MemoryLimit=256M');
        ok(!/^Conflicts=/m.test(unit));
        ok(!/killed only after TimeoutStopSec/.test(unit), 'B5: with KillMode=mixed the rest of the unit goes as soon as node exits');
        const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
        ok(!/anything else is answered\s+`last: \{id: null/.test(readme), 'B5: a valid id with an unknown action is echoed');
        ok(/systemctl stop/.test(readme) && /shutdown/.test(readme), 'the README says which stops wait for the job');
    });
    done();
})();
