// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const { createService } = require('../service.js');
const { parseRequest, claim } = require('../request.js');

const MB = 1048576;
const lockOpts = { pid: 4242, readBootId: () => 'b', kill: () => true, stepMs: 5, timeoutMs: 50 };
function setup(o) {
    o = o || {};
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-svc-'));
    const p = { root: path.join(dir, 'root'), settings: path.join(dir, 'root', 'settings.json'), log: path.join(dir, 'root', 'log'),
        run: path.join(dir, 'run'), oap: path.join(dir, 'oap'), customApps: path.join(dir, 'data', 'custom_apps.json'),
        deployLock: path.join(dir, 'lock'), cgroup: path.join(dir, 'cg'), proc: path.join(dir, 'proc'), group: '' };
    [p.root, p.run, p.oap, path.dirname(p.customApps), p.cgroup, p.proc].forEach((d) => fs.mkdirSync(d));
    fs.writeFileSync(p.customApps, JSON.stringify({
        jap_sysmon: { '-enabled': 'true', '-appStartType': 'autostart' },
        sys_monitor: { '-enabled': 'true', '-appStartType': 'manually' },
        odd: { '-appStartType': 'lum' } }, null, 2) + '\n');
    [[12245, 'jap_sysmon', '1.0.6', 'autostart'], [12221, 'sys_monitor', '1.0.9', null]].forEach((a) => {
        fs.mkdirSync(path.join(p.oap, 'oap_' + a[0]));
        fs.mkdirSync(path.join(p.oap, 'oap_' + a[0], 'source'));
        const pkg = { name: a[1], version: a[2] };
        if (a[3]) pkg.mguAppStartType = a[3];
        fs.writeFileSync(path.join(p.oap, 'oap_' + a[0], 'source', 'package.json'), JSON.stringify(pkg));
    });
    if (!o.noGroup) {
        const w = (f, v) => fs.writeFileSync(path.join(p.cgroup, f), String(v));
        w('memory.limit_in_bytes', 1000 * MB); w('memory.usage_in_bytes', 977 * MB); w('memory.max_usage_in_bytes', 1000 * MB);
        w('memory.failcnt', 5); w('memory.memsw.limit_in_bytes', 2000 * MB); w('memory.stat', 'swap 104857600\n');
    } else fs.rmdirSync(p.cgroup);
    fs.writeFileSync(path.join(p.proc, 'meminfo'), 'MemAvailable:    ' + ((o.availMb || 1600) * 1024) + ' kB\n');
    fs.mkdirSync(path.join(p.proc, '101'));
    fs.writeFileSync(path.join(p.proc, '101', 'status'), 'Uid:\t12245\t12245\t12245\t12245\nVmRSS:\t65536 kB\nVmSwap:\t10240 kB\n');
    const lines = [];
    const svc = createService(p, { now: () => 1000, journal: (l) => lines.push(l), lockOpts });
    return { p, svc, lines };
}
const limitOf = (p) => Number(fs.readFileSync(path.join(p.cgroup, 'memory.limit_in_bytes'), 'utf8')) / MB;
const typeOf = (p, id) => JSON.parse(fs.readFileSync(p.customApps, 'utf8'))[id]['-appStartType'];
const settings = (p) => JSON.parse(fs.readFileSync(p.settings, 'utf8'));

(async () => {
    await test('parseRequest: ids, actions, args', async () => {
        eq(parseRequest('{"id":"r1","action":"autostart","args":{"app":"a","on":false}}'), { req: { id: 'r1', action: 'autostart', args: { app: 'a', on: false } } });
        eq(parseRequest('x').why, 'not JSON');
        eq(parseRequest('[]').why, 'not an object');
        eq(parseRequest('{"id":"a b","action":"memory"}').why, 'bad id');
        eq(parseRequest('{"id":"r1","action":"reboot"}'), { id: 'r1', why: 'unknown action' });
        eq(parseRequest('{"id":"r1","action":"memory_default","args":[1]}').req.args, {});
    });
    await test('claim: renamed first, read once, gone after; a directory in its place is refused', async () => {
        const { p } = setup();
        eq(claim(p.run), null);
        fs.writeFileSync(path.join(p.run, 'request'), '{"id":"r1"}');
        eq(claim(p.run), { text: '{"id":"r1"}' });
        eq(fs.readdirSync(p.run), []);
        fs.mkdirSync(path.join(p.run, 'request'));
        ok(claim(p.run).why);
    });
    await test('status: the Store apps with their memory, the group and the choices', async () => {
        const { svc } = setup();
        const s = svc.status();
        eq(s.apps.map((a) => [a.id, a.version, a.uid, a.now, a.next, a.def, a.saved, a.running, a.rssMb, a.swapMb]), [
            ['jap_sysmon', '1.0.6', 12245, 'autostart', 'autostart', 'autostart', null, true, 64, 10],
            ['odd', null, null, 'lum', 'lum', 'manually', null, false, 0, 0],
            ['sys_monitor', '1.0.9', 12221, 'manually', 'manually', 'manually', null, false, 0, 0]]);
        eq(s.customApps, { ok: true });
        eq([s.memory.limitMb, s.memory.usageMb, s.memory.swapMb, s.memory.availMb, s.memory.savedMb, s.memory.bmwMb],
            [1000, 977, 100, 1600, null, 1000]);
        eq(s.memory.choices.map((c) => [c.mb, c.why]), [[1000, null], [1100, null], [1200, null], [1300, null], [1400, null], [1500, null]]);
    });
    await test('autostart off: saved, written, said; on again (its default): the choice goes, the file follows', async () => {
        const { p, svc } = setup();
        let r = await svc.handle({ id: 'r1', action: 'autostart', args: { app: 'jap_sysmon', on: false } });
        eq(r.ok, true);
        ok(/jap_sysmon starts only when opened from the next start of the iDrive/.test(r.message), r.message);
        eq(typeOf(p, 'jap_sysmon'), 'manually');
        eq(settings(p), { autostart: { jap_sysmon: 'manually' }, memory_mb: null });
        eq(svc.status().apps[0].next, 'manually');
        r = await svc.handle({ id: 'r2', action: 'autostart', args: { app: 'jap_sysmon', on: true } });
        eq(r.ok, true);
        eq(typeOf(p, 'jap_sysmon'), 'autostart');
        eq(settings(p), { autostart: {}, memory_mb: null });
    });
    await test('autostart refused: not a Store app, lum, a bad "on"; mgu-deploy busy keeps the choice for later', async () => {
        const { p, svc } = setup();
        ok(/not an app from the Store/.test((await svc.handle({ id: 'r', action: 'autostart', args: { app: 'trigger_service', on: false } })).message));
        ok(/lum/.test((await svc.handle({ id: 'r', action: 'autostart', args: { app: 'odd', on: false } })).message));
        ok(/true or false/.test((await svc.handle({ id: 'r', action: 'autostart', args: { app: 'jap_sysmon', on: 'no' } })).message));
        ok(/__proto__|not an app/.test((await svc.handle({ id: 'r', action: 'autostart', args: { app: '__proto__', on: false } })).message));
        fs.writeFileSync(p.deployLock, '777 b\n');
        const r = await svc.handle({ id: 'r', action: 'autostart', args: { app: 'jap_sysmon', on: false } });
        eq(r.ok, false);
        ok(/busy/.test(r.message) && /saved/.test(r.message), r.message);
        eq(typeOf(p, 'jap_sysmon'), 'autostart');
        eq(settings(p).autostart, { jap_sysmon: 'manually' });
    });
    await test('memory for now: the kernel value, nothing saved; at every start: saved; BMW default: 1000 and nothing saved', async () => {
        const { p, svc } = setup();
        let r = await svc.handle({ id: 'm1', action: 'memory', args: { mb: 1200, keep: false } });
        eq([r.ok, limitOf(p), fs.existsSync(p.settings)], [true, 1200, false]);
        ok(/until the next start/.test(r.message));
        r = await svc.handle({ id: 'm2', action: 'memory', args: { mb: 1300, keep: true } });
        eq([r.ok, limitOf(p), settings(p).memory_mb], [true, 1300, 1300]);
        r = await svc.handle({ id: 'm3', action: 'memory_default', args: {} });
        eq([r.ok, limitOf(p), settings(p).memory_mb], [true, 1000, null]);
    });
    await test('memory refused: off the list, too little free memory, no group; nothing written', async () => {
        let s = setup({ availMb: 500 });
        let r = await s.svc.handle({ id: 'm', action: 'memory', args: { mb: 1200, keep: true } });
        eq(r.ok, false);
        ok(/under 400 MB free/.test(r.message));
        eq([limitOf(s.p), fs.existsSync(s.p.settings)], [1000, false]);
        r = await s.svc.handle({ id: 'm', action: 'memory', args: { mb: 1234 } });
        ok(/not one of/.test(r.message));
        s = setup({ noGroup: true });
        r = await s.svc.handle({ id: 'm', action: 'memory', args: { mb: 1200 } });
        ok(/not there/.test(r.message));
    });
    await test('boot applies the saved memory and the start types mgu-deploy rewrote; says what it did', async () => {
        const { p, svc, lines } = setup();
        fs.writeFileSync(p.settings, JSON.stringify({ autostart: { jap_sysmon: 'manually', gone: 'manually' }, memory_mb: 1300 }));
        await svc.boot();
        eq([limitOf(p), typeOf(p, 'jap_sysmon')], [1300, 'manually']);
        ok(lines.some((l) => /1300 MB/.test(l)) && lines.some((l) => /jap_sysmon/.test(l)), lines.join(' | '));
    });
    await test('boot without a group or a file: nothing written, it says why; bad settings count as none', async () => {
        const { p, svc, lines } = setup({ noGroup: true });
        fs.writeFileSync(p.settings, JSON.stringify({ autostart: { jap_sysmon: 'bogus' }, memory_mb: 1250 }));
        await svc.boot();
        eq(typeOf(p, 'jap_sysmon'), 'autostart');
        fs.unlinkSync(p.customApps);
        fs.writeFileSync(p.settings, JSON.stringify({ autostart: {}, memory_mb: 1200 }));
        await svc.boot();
        ok(lines.some((l) => /not there/.test(l)) && lines.some((l) => /no /.test(l)), lines.join(' | '));
    });
    await test('tick: a request is claimed, answered in status.json; a bad one is said; mgu-deploy rewrites are undone', async () => {
        const { p, svc } = setup();
        fs.writeFileSync(path.join(p.run, 'request'), JSON.stringify({ id: 'r9', action: 'autostart', args: { app: 'jap_sysmon', on: false } }));
        await svc.tick();
        const st = JSON.parse(fs.readFileSync(path.join(p.run, 'status.json'), 'utf8'));
        eq(st.last, { id: 'r9', action: 'autostart', ok: true, message: st.last.message });
        fs.writeFileSync(path.join(p.run, 'request'), 'nope');
        await svc.tick();
        eq(JSON.parse(fs.readFileSync(path.join(p.run, 'status.json'), 'utf8')).last, { id: null, action: null, ok: false, message: 'bad request: not JSON' });
        /* mgu-deploy updates the app and writes its own type back */
        const c = JSON.parse(fs.readFileSync(p.customApps, 'utf8'));
        c.jap_sysmon['-appStartType'] = 'autostart';
        fs.writeFileSync(p.customApps, JSON.stringify(c, null, 2) + '\n');
        fs.utimesSync(p.customApps, new Date(), new Date(Date.now() + 5000));
        await svc.tick({ force: true });
        eq(typeOf(p, 'jap_sysmon'), 'manually');
    });
    done();
})();
