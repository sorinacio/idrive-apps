// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { setup, until } = require('./rig.js');
const jobs = require('../jobs.js');
const { mkdirp } = require('../fsx.js');
const { key } = require('./fixed_keys.js');

const WIN = process.platform === 'win32';
function skip(name, why) { console.log('skip ' + name + ' (' + why + ')'); }
const CODE_40 = { addr: 0x40, changes: [{ did: '3510', start: 11, end: 11, mask: 32, hex: '00' }] };
function logFiles(p, re) { return (fs.existsSync(p.log) ? fs.readdirSync(p.log) : []).filter((f) => re.test(f)).map((f) => path.join(p.log, f)); }
async function scanned() {
    const s = setup();
    s.ask({ id: 'sc', action: 'scan', args: { full: true } });
    await s.r.tick();
    return s;
}
/* Replaces a jobs function for one test: the runner calls jobs.<name> through the module object. */
async function withJob(name, fn, body) {
    const orig = jobs[name];
    jobs[name] = fn;
    try { return await body(); } finally { jobs[name] = orig; }
}
function bad(s) { const l = s.status().last; return l && l.ok === false && /^bad request/.test(l.message) ? l : null; }
function refusedId(s) { const l = bad(s); ok(l, 'not refused: ' + JSON.stringify(s.status().last)); return l.id; }

(async () => {
    await test('scan then code through request and status files', async () => {
        const { p, mods, r, ask, status } = setup();
        ask({ id: 'a1', action: 'scan', args: { full: true } });
        ok(await r.tick());
        eq(status().last, { id: 'a1', action: 'scan', ok: true, message: '2 modules' });
        ask({ id: 'a2', action: 'code', args: CODE_40 });
        ok(await r.tick());
        eq(status().last, { id: 'a2', action: 'code', ok: true, message: 'coded and verified' });
        eq(mods[0x40].pages['3510'][11], 0x9b);
        ok(logFiles(p, /-code-40\.txt$/).length === 1);
        eq(status().busy, false);
    });
    await test('a bad request is answered, not run', async () => {
        const { r, ask, status } = setup();
        ask({ id: 'b1', action: 'format_disk', args: {} });
        ok(await r.tick());
        eq([status().last.ok, /unknown action/.test(status().last.message)], [false, true]);
        ask('not json');
        ok(await r.tick());
        eq(status().last.ok, false);
    });
    await test('no request: nothing happens', async () => {
        const { r } = setup();
        eq(await r.tick(), false);
    });
    await test('backup of an unknown module is refused, of a scanned one saved', async () => {
        const { r, ask, status } = setup();
        ask({ id: 'c1', action: 'backup', args: { addr: 0x40 } });
        ok(await r.tick());
        eq([status().last.ok, /scan first/.test(status().last.message)], [false, true]);
        ask({ id: 'c2', action: 'scan', args: { full: true } });
        await r.tick();
        ask({ id: 'c3', action: 'backup', args: { addr: 0x40 } });
        ok(await r.tick());
        eq([status().last.ok, /^saved /.test(status().last.message)], [true, true]);
    });
    await test('backup of a module with a state file lacking cafds is refused cleanly', async () => {
        const { p, r, ask, status } = setup();
        mkdirp(p.state);
        fs.writeFileSync(path.join(p.state, '40.json'), JSON.stringify({ addr: 0x40, vin: 'WBA00000000000000', state: 'unknown' }));
        ask({ id: 'd1', action: 'backup', args: { addr: 0x40 } });
        ok(await r.tick());
        eq([status().last.ok, status().last.message], [false, 'module 40 has no known coding: scan first']);
    });
    await test('restore_all on a car at its baselines writes nothing and says so', async () => {
        const { car, r, ask, status } = await scanned();
        ask({ id: 'e1', action: 'restore_all', args: { critical_confirmed: true } });
        ok(await r.tick());
        eq(status().last, { id: 'e1', action: 'restore_all', ok: true, message: 'every module matches its baseline' });
        eq(car.log.filter((l) => /^[0-9a-f]{2} 2e/.test(l)), []);
    });
    await test('restore_all counts the modules it skipped and the ones it restored', async () => {
        const { p, mods, car, r, ask, status } = await scanned();
        const cj = JSON.parse(fs.readFileSync(path.join(p.state, 'car.json')));
        cj.modules.push({ addr: 0x29, name: 'DSC', state: 'ready', critical: true });
        fs.writeFileSync(path.join(p.state, 'car.json'), JSON.stringify(cj));
        ask({ id: 'e2', action: 'restore_all', args: { critical_confirmed: true } });
        ok(await r.tick());
        eq(status().last, { id: 'e2', action: 'restore_all', ok: true, message: 'every module matches its baseline, 1 skipped (no baseline)' });
        eq(car.log.filter((l) => /^[0-9a-f]{2} 2e/.test(l)), []);
        mods[0x40].pages['3510'][11] = 0x9b;
        ask({ id: 'e3', action: 'restore_all', args: { critical_confirmed: true } });
        ok(await r.tick());
        eq(status().last, { id: 'e3', action: 'restore_all', ok: true, message: '1 module(s) restored, 1 skipped (no baseline)' });
        eq(mods[0x40].pages['3510'][11], 0xbb);
    });
    await test('restore_all says what was restored, what is pending and what failed', async () => {
        const { r, ask, status } = setup();
        await withJob('restoreAll', async () => ({ ok: false, results: [
            { addr: 0x40, ok: true, message: 'restored to baseline' },
            { addr: 0x29, ok: true, message: 'no baseline: skipped' },
            { addr: 0x44, ok: false, message: 'FRM: refused coding; nothing was written' },
            { addr: 0x63, ok: true, pending: true, message: 'HU_MGU: restarting the head unit; the check finishes after the reboot' }
        ] }), async () => {
            ask({ id: 'e4', action: 'restore_all', args: { critical_confirmed: true } });
            ok(await r.tick());
        });
        eq(status().last, { id: 'e4', action: 'restore_all', ok: false,
            message: '1 module(s) restored, 1 skipped (no baseline); head unit restarting; the check finishes after the reboot; 44: FRM: refused coding; nothing was written' });
        await withJob('restoreAll', async () => ({ ok: true, results: [
            { addr: 0x63, ok: true, pending: true, message: 'HU_MGU: restarting the head unit; the check finishes after the reboot' }] }), async () => {
            ask({ id: 'e5', action: 'restore_all', args: { critical_confirmed: true } });
            ok(await r.tick());
        });
        eq(status().last, { id: 'e5', action: 'restore_all', ok: true, message: 'head unit restarting; the check finishes after the reboot' });
    });
    await test('code and restore pass on the message of the job (the head unit pending its reboot)', async () => {
        const { r, ask, status } = setup();
        const msg = 'HU_MGU: restarting the head unit; the check finishes after the reboot';
        await withJob('code', async () => ({ pending: true, message: msg }), async () => {
            ask({ id: 'g1', action: 'code', args: { addr: 0x63, changes: [] } });
            ok(await r.tick());
        });
        eq(status().last, { id: 'g1', action: 'code', ok: true, message: msg });
        const s2 = setup();   /* B1: after a pending result this runner refuses every request */
        await withJob('restore', async () => ({ ok: true, module: {} }), async () => {
            s2.ask({ id: 'g2', action: 'restore', args: { addr: 0x40, file: 'x.json' } });
            ok(await s2.r.tick());
        });
        eq(s2.status().last, { id: 'g2', action: 'restore', ok: true, message: 'restored and verified' });
    });
    await test('a pending verification that fails makes the job fail and the file go', async () => {
        const { p, r, ask, status } = await scanned();
        const f = path.join(p.state, 'pending_verify.json');
        fs.writeFileSync(f, JSON.stringify({ addr: 0x40, at: 'x', verify: { kind: 'restore', file: 'gone.json' } }));
        ask({ id: 'f1', action: 'verify', args: {} });
        ok(await r.tick());
        eq(status().last.ok, false);
        ok(!fs.existsSync(f));
        ask({ id: 'f2', action: 'verify', args: {} });
        await r.tick();
        eq([status().last.ok, status().last.message], [true, 'nothing to verify']);
    });
    await test('verifyNow with nothing pending creates no transport', async () => {
        const { r, box } = setup();
        eq(await r.verifyNow(), false);
        eq(box.spawns, 0);
    });

    /* During a job */
    await test('during a job: busy, its id, the marker, and a log file that already has its lines', async () => {
        const { p, r, ask, peek, status } = await scanned();
        ask({ id: 'j1', action: 'code', args: CODE_40 });
        const job = r.tick();
        const s = await until(() => { const x = peek(); return x && x.busy && x.job && x.job.lines.length >= 3 ? x : null; });
        eq([s.busy, s.job.id, s.job.action, s.job.module], [true, 'j1', 'code', 0x40]);
        ok(r.busy());
        const marker = JSON.parse(fs.readFileSync(path.join(p.state, 'job.json')));
        eq([marker.id, marker.action, marker.addr, typeof marker.started], ['j1', 'code', 0x40, 'string']);
        const files = logFiles(p, /-code-40\.txt$/);
        eq(files.length, 1);
        const text = fs.readFileSync(files[0], 'utf8');
        s.job.lines.forEach((l) => ok(text.indexOf(l + '\n') >= 0, 'the log lacks ' + l));
        await job;
        ok(!r.busy());
        ok(!fs.existsSync(path.join(p.state, 'job.json')));
        eq(status().last.id, 'j1');
    });
    await test('the job log keeps every line, the status the last 200', async () => {
        const { p, r, ask, peek, status } = setup();
        let mid = null;
        await withJob('code', async (ctx) => {
            for (let i = 0; i < 250; i++) ctx.log('line ' + i);
            mid = peek();
            return {};
        }, async () => {
            ask({ id: 'k1', action: 'code', args: { addr: 0x40, changes: [] } });
            await r.tick();
        });
        const text = fs.readFileSync(logFiles(p, /-code-40\.txt$/)[0], 'utf8');
        ok(text.indexOf('line 0\n') >= 0 && text.indexOf('line 249\n') >= 0);
        eq([mid.job.lines.length, mid.job.lines[0], mid.job.lines[199]], [200, 'line 50', 'line 249']);
        eq(status().last.ok, true);
    });
    await test('each line goes to the journal with the job id', async () => {
        const { r, ask, journal } = setup();
        await withJob('code', async (ctx) => { ctx.log('hello'); return {}; }, async () => {
            ask({ id: 'k2', action: 'code', args: { addr: 0x40, changes: [] } });
            await r.tick();
        });
        ok(journal.indexOf('[k2] hello') >= 0, JSON.stringify(journal));
    });
    await test('no key material in the job logs, the journal or status.json', async () => {
        const { p, fx, r, ask, status, journal } = await scanned();
        ask({ id: 'k3', action: 'code', args: CODE_40 });
        await r.tick();
        eq(status().last.ok, true);
        const text = [fs.readFileSync(path.join(p.run, 'status.json'), 'utf8'), journal.join('\n')]
            .concat(fs.readdirSync(p.log).map((f) => fs.readFileSync(path.join(p.log, f), 'utf8'))).join('\n');
        ok(/27 02 L3 key/.test(text), 'the code job did not log its security access');
        const flat = text.replace(/\s+/g, '').toLowerCase();
        let checked = 0;
        ['bdc', 'hu'].forEach((m) => ['ncd', 'l3'].forEach((k) => ['modulus_hex', 'private_exponent_hex'].forEach((h) => {
            const hex = fx.keys[m][k][h].toLowerCase();
            [hex.slice(0, 32), hex.slice(96, 128), hex.slice(-32)].forEach((part) => {
                ok(flat.indexOf(part) < 0, m + ' ' + k + ' ' + h + ' is in a log');
                checked++;
            });
        })));
        eq(checked, 24);
    });
    await test('a scan shows its progress in the status', async () => {
        const { r, ask, peek } = setup();
        ask({ id: 'p1', action: 'scan', args: { full: true } });
        const job = r.tick();
        const s = await until(() => { const x = peek(); return x && x.busy && /^scanning [0-9A-F]{2}$/.test(x.job.step) ? x : null; });
        eq(s.job.id, 'p1');
        await job;
    });

    /* A service that stops */
    await test('a job marker left by a dead service is reported at the next start', async () => {
        const { p, make, status, journal } = setup();
        mkdirp(p.state);
        fs.writeFileSync(path.join(p.state, 'job.json'), JSON.stringify({ id: 'm1', action: 'code', addr: 0x40, started: '2026-12-12T10:00:00.000Z' }));
        const r2 = make();
        const want = { id: 'm1', action: 'code', ok: false, message: 'the service stopped during code on 40; scan and check the module' };
        eq(r2.status().last, want);
        eq(status().last, want);
        eq(status().busy, false);
        ok(!fs.existsSync(path.join(p.state, 'job.json')));
        ok(journal.some((l) => /the service stopped during code on 40/.test(l)));
        fs.writeFileSync(path.join(p.state, 'job.json'), JSON.stringify({ id: 'm2', action: 'restore_all', addr: null }));
        eq(make().status().last.message, 'the service stopped during restore_all; scan and check the module');
    });
    await test('an exit during a job leaves busy false and says the service stopped', async () => {
        const { p, r, ask, peek, status } = await scanned();
        ask({ id: 'x1', action: 'code', args: CODE_40 });
        const job = r.tick();
        await until(() => { const x = peek(); return x && x.busy; });
        r.exiting();
        eq([status().busy, status().job, status().last], [false, null,
            { id: 'x1', action: 'code', ok: false, message: 'the service stopped during code on 40; scan and check the module' }]);
        const marker = JSON.parse(fs.readFileSync(path.join(p.state, 'job.json')));   // B5: the next start reports it too
        eq([marker.id, marker.action, marker.addr], ['x1', 'code', 0x40]);
        await job;
    });

    /* The request file: nothing in the run dir is trusted */
    await test('the app\'s request ids are accepted', async () => {
        const { r, ask, status } = setup();
        const id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        ask({ id, action: 'verify', args: {} });
        ok(await r.tick());
        eq(status().last, { id, action: 'verify', ok: true, message: 'nothing to verify' });
    });
    await test('a bad id is a bad request, and is not echoed', async () => {
        const s = setup();
        for (const id of ['a"$(reboot)`x', 'a/b', 'a b', '', 'x'.repeat(65), 7, null]) {
            s.ask({ id, action: 'scan', args: { full: true } });
            ok(await s.r.tick());
            const l = bad(s);
            ok(l, 'not refused: ' + JSON.stringify(id));
            eq(l.id, null);
        }
        ok(fs.readFileSync(path.join(s.p.run, 'status.json'), 'utf8').indexOf('reboot') < 0);
        eq(s.box.spawns, 0);
    });
    await test('an unknown action is not echoed into the status', async () => {
        const s = setup();
        s.ask({ id: 'u1', action: 'x"$(reboot)', args: {} });
        ok(await s.r.tick());
        const l = bad(s);
        ok(l);
        eq([l.id, l.action], ['u1', null]);
        ok(fs.readFileSync(path.join(s.p.run, 'status.json'), 'utf8').indexOf('reboot') < 0);
    });
    await test('an oversized request is a bad request', async () => {
        const s = setup();
        const big = JSON.stringify({ id: 'big', action: 'verify', args: {}, pad: '' });
        s.ask(big.slice(0, -2) + 'x'.repeat(64 * 1024) + '"}');
        ok(await s.r.tick());
        eq(refusedId(s), null);
        ok(!fs.existsSync(path.join(s.p.run, 'request')));
        const fits = JSON.stringify({ id: 'fits', action: 'verify', args: {} });
        s.ask(fits + ' '.repeat(64 * 1024 - fits.length));
        ok(await s.r.tick());
        eq(s.status().last.id, 'fits');
    });
    await test('a symlinked request is not followed, and its target is kept', async () => {
        if (WIN) return skip('symlink request', 'O_NOFOLLOW and symlinks are Linux-only here; the service runs on Linux');
        const s = setup();
        const victim = path.join(s.root, 'victim.json');
        const body = JSON.stringify({ id: 'v1', action: 'scan', args: { full: true } });
        fs.writeFileSync(victim, body);
        fs.symlinkSync(victim, path.join(s.p.run, 'request'));
        ok(await s.r.tick());
        eq(refusedId(s), null);
        eq(fs.readFileSync(victim, 'utf8'), body);
        eq(s.box.spawns, 0);
        eq(fs.readdirSync(s.p.run).filter((f) => /^request/.test(f)), []);
    });
    await test('a FIFO request does not block the service', async () => {
        if (WIN) return skip('FIFO request', 'no mkfifo on Windows');
        const s = setup();
        const fifo = path.join(s.p.run, 'request');
        const mk = cp.spawnSync('mkfifo', [fifo]);
        if (mk.status !== 0) return skip('FIFO request', 'mkfifo failed');
        ok(await s.r.tick());
        eq(refusedId(s), null);
        eq(fs.readdirSync(s.p.run).filter((f) => /^request/.test(f)), []);
    });
    await test('a request the app replaces while one is claimed is not lost', async () => {
        const s = setup();
        s.ask({ id: 'q1', action: 'verify', args: {} });
        const real = { openSync: fs.openSync, readFileSync: fs.readFileSync };
        let planted = false;
        const plant = (f) => {
            if (planted || String(f).indexOf(s.p.run) !== 0 || !/^request/.test(path.basename(String(f)))) return;
            planted = true;
            s.ask({ id: 'q2', action: 'verify', args: {} });
        };
        fs.openSync = function (f) { const v = real.openSync.apply(fs, arguments); plant(f); return v; };
        fs.readFileSync = function (f) { const v = real.readFileSync.apply(fs, arguments); plant(f); return v; };
        try { ok(await s.r.tick()); } finally { Object.assign(fs, real); }
        ok(planted);
        eq(s.status().last.id, 'q1');
        ok(await s.r.tick(), 'the second request is gone');
        eq(s.status().last.id, 'q2');
    });
    /* Final fix: the head unit's restart (B1) and the boot check's results (B2) */
    const HU_OK = { patch: { 0x63: { refuse: false, silentAfterReset: 0 } } };
    const HU_ON = [{ did: '3000', start: 0, end: 0, mask: 4, hex: '01' }];
    await test('B1: once the head unit is restarting, every request is refused, nothing more is sent and the check waits for the reboot', async () => {
        const s = setup({ car: HU_OK, bootId: () => 'boot-1' });
        s.ask({ id: 'h0', action: 'scan', args: { full: true } });
        await s.r.tick();
        s.ask({ id: 'h1', action: 'code', args: { addr: 0x63, changes: HU_ON } });
        ok(await s.r.tick());
        eq(s.status().last, { id: 'h1', action: 'code', ok: true, message: 'HU_MGU: restarting the head unit; the check finishes after the reboot' });
        const file = path.join(s.p.state, 'pending_verify.json');
        eq(JSON.parse(fs.readFileSync(file)).boot_id, 'boot-1');
        const i = s.car.log.lastIndexOf('63 1101');
        ok(i > 0, s.car.log.join(' | '));
        const spawns = s.box.spawns;
        for (const req of [{ id: 'h2', action: 'verify', args: {} }, { id: 'h3', action: 'scan', args: { full: true } }, { id: 'h4', action: 'code', args: CODE_40 }]) {
            s.ask(req);
            ok(await s.r.tick());
            eq(s.status().last, { id: req.id, action: req.action, ok: false, message: 'the head unit is restarting' });
        }
        eq(await s.r.verifyNow(), false);
        eq(s.box.spawns, spawns, 'a transport was created');
        eq(s.car.log.slice(i + 1), []);
        ok(fs.existsSync(file));
    });
    await test('B2: the check after a reboot leaves last alone; its result, its tries and its time are in status.boot', async () => {
        const s = await scanned();
        const file = path.join(s.p.state, 'pending_verify.json');
        fs.writeFileSync(file, JSON.stringify({ addr: 0x40, at: 'x', verify: { kind: 'code', changes: [] } }));
        s.box.dead = true;
        eq(await s.r.verifyNow(), true, 'a read failure is worth another try');
        const st = s.status();
        eq(st.last, { id: 'sc', action: 'scan', ok: true, message: '2 modules' });
        eq([st.boot.ok, st.boot.tries, typeof st.boot.at], [false, 1, 'string']);
        ok(/could not read the module/.test(st.boot.message), st.boot.message);
        s.box.dead = false;
        eq(await s.r.verifyNow(), false);
        eq(s.status().last.id, 'sc');
        eq([s.status().boot.ok, s.status().boot.message, s.status().boot.tries], [true, 'verified after the reboot', 2]);
        ok(!fs.existsSync(file));
    });
    await test('B2: a check that cannot run, or a head unit that has not restarted, is not tried again', async () => {
        const s = setup({ bootId: () => 'boot-1' });
        const file = path.join(s.p.state, 'pending_verify.json');
        mkdirp(s.p.state);
        fs.writeFileSync(file, JSON.stringify({ addr: 0x63, at: 'x', verify: { kind: 'code', changes: [] } }));   // the module is not known
        eq(await s.r.verifyNow(), false);
        eq(s.status().boot.ok, false);
        ok(/cannot run: the module is not known/.test(s.status().boot.message), s.status().boot.message);
        fs.writeFileSync(file, JSON.stringify({ addr: 0x63, at: 'x', boot_id: 'boot-1', verify: { kind: 'code', changes: [] } }));
        eq(await s.r.verifyNow(), false);
        eq(s.status().boot, Object.assign({}, s.status().boot, { ok: false, waiting: true, tries: 2,
            message: 'the head unit has not restarted yet; the check runs after its reboot' }));
        eq(s.car.log, []);
        ok(fs.existsSync(file));
    });
    /* Final fix 2 */
    await test('F3: restore_all says how many read-only modules it skipped', async () => {
        const s = setup({ car: { bdcSign: key('other') } });
        s.ask({ id: 'ro0', action: 'scan', args: { full: true } });
        await s.r.tick();
        eq(JSON.parse(fs.readFileSync(path.join(s.p.state, '40.json'))).state, 'read_only');
        s.ask({ id: 'ro1', action: 'restore_all', args: { critical_confirmed: true } });
        ok(await s.r.tick());
        eq(s.status().last, { id: 'ro1', action: 'restore_all', ok: true, message: 'every module matches its baseline, 1 read only (skipped)' });
        eq(s.car.log.filter((l) => /^[0-9a-f]{2} 2e/.test(l)), []);
    });
    /* Final fix 3 */
    await test('I1: a code stopped before the last SIGNATURE leaves the module invalid; restore_all restores it and never says it matches', async () => {
        const s = await scanned();
        s.mods[0x40].failWriteDid = '3456';   // refused at every try: the put-back stops at the same write
        s.ask({ id: 'i10', action: 'code', args: CODE_40 });
        ok(await s.r.tick());
        const last = s.status().last;
        ok(last.ok === false && /restore it from \S+ in Backups/.test(last.message), last.message);
        s.mods[0x40].failWriteDid = null;
        eq(JSON.parse(fs.readFileSync(path.join(s.p.state, '40.json'))).state, 'invalid');
        s.ask({ id: 'i11', action: 'restore_all', args: { critical_confirmed: true } });
        ok(await s.r.tick());
        eq(s.status().last, { id: 'i11', action: 'restore_all', ok: true, message: '1 module(s) restored' });
    });
    await test('G2: after a reboot, a check that cannot run goes to status.boot, its file goes, and the head unit can be coded again', async () => {
        const s = setup({ bootId: () => 'boot-2' });
        const file = path.join(s.p.state, 'pending_verify.json');
        mkdirp(s.p.state);
        fs.writeFileSync(file, JSON.stringify({ addr: 0x63, at: 'x', boot_id: 'boot-1', verify: { kind: 'code', changes: [] } }));
        eq(await s.r.verifyNow(), false, 'not worth another try');
        const b = s.status().boot;
        eq([b.ok, b.message, b.tries], [false, 'the check after the reboot could not run: the module 63 is not known; the head unit was not checked', 1]);
        ok(!fs.existsSync(file));
        s.ask({ id: 'g20', action: 'scan', args: { full: true } });
        await s.r.tick();
        s.ask({ id: 'g21', action: 'code', args: { addr: 0x63, changes: HU_ON } });
        await s.r.tick();
        ok(!/pending/.test(s.status().last.message), s.status().last.message);
        ok(s.car.log.some((l) => /^63 1041/.test(l)), 'the head unit job ran');
    });
    await test('G3: a check waiting for the reboot starts no hmictl, from the boot check or from the app', async () => {
        const s = setup({ bootId: () => 'boot-1' });
        const file = path.join(s.p.state, 'pending_verify.json');
        mkdirp(s.p.state);
        fs.writeFileSync(file, JSON.stringify({ addr: 0x63, at: 'x', boot_id: 'boot-1', verify: { kind: 'code', changes: [] } }));
        eq(await s.r.verifyNow(), false);
        eq(s.box.spawns, 0, 'hmictl was started');
        eq([s.status().boot.ok, s.status().boot.waiting, s.status().boot.message], [false, true, 'the head unit has not restarted yet; the check runs after its reboot']);
        s.ask({ id: 'g30', action: 'verify', args: {} });
        ok(await s.r.tick());
        eq(s.box.spawns, 0, 'hmictl was started for the app\'s verify');
        eq(s.status().last, { id: 'g30', action: 'verify', ok: false, message: 'the head unit has not restarted yet; the check runs after its reboot' });
        ok(fs.existsSync(file));
    });
    done();
})();
