// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* coding: the Coding app's service. `node coding_tool.js run` (systemd coding.service).
 * One instance (the lock), a run dir only root and the apps' group can write, a request every 500 ms, the check after
 * a head-unit reboot retried until the module answers, and a stop that waits for the job in progress. */
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
const { paths } = require('./paths.js');
const { createRunner } = require('./runner.js');
const { mkdirp } = require('./fsx.js');

function rand() { return nodeCrypto.randomBytes(6).toString('hex'); }
function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* The command line of a pid: a string, null when there is no such process, undefined when there is no /proc. */
function readCmdline(pid) {
    if (!fs.existsSync('/proc/self/cmdline')) return undefined;
    try { return fs.readFileSync('/proc/' + pid + '/cmdline', 'latin1'); } catch (e) { return null; }
}
/* A lock's pid is alive only if it runs coding_tool.js: a dead service's pid may belong to anything by now. */
function pidAlive(pid, o) {
    o = o || {};
    const cmd = (o.proc || readCmdline)(pid);
    if (cmd !== undefined) return typeof cmd === 'string' && cmd.indexOf('coding_tool.js') >= 0;
    try { (o.kill || process.kill)(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function readLock(file) {
    try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) { return e.code === 'ENOENT' ? null : ''; }
}
/* The lock is a hard link to a file that already holds the pid: it never exists empty, and only one link wins. */
function tryLink(file, pid) {
    const tmp = file + '.' + pid + '.' + rand() + '.tmp';
    try {
        fs.writeFileSync(tmp, pid, { flag: 'wx', mode: 0o644 });
        fs.linkSync(tmp, file);
        return true;
    } catch (e) {
        if (e.code === 'EEXIST') return false;
        throw e;
    } finally {
        try { fs.unlinkSync(tmp); } catch (e) { /* gone */ }
    }
}
/* A stale lock goes only if it is still the one judged stale: moved aside first, put back if another took its place. */
function dropStale(file, held) {
    const aside = file + '.stale.' + rand();
    try { fs.renameSync(file, aside); } catch (e) { return; }
    if (readLock(aside) !== held) { try { fs.linkSync(aside, file); } catch (e) { /* a newer lock is in place */ } }
    try { fs.unlinkSync(aside); } catch (e) { /* gone */ }
}
/* true when this process holds the lock. An empty or unreadable lock counts as held: tried 3 more times, 100 ms apart. */
async function lock(file, o) {
    o = o || {};
    const pid = String(o.pid || process.pid);
    const retryMs = o.retryMs === undefined ? 100 : o.retryMs;
    for (let i = 0; i < 4; i++) {
        if (tryLink(file, pid)) return true;
        const held = readLock(file);
        if (held === null) continue;
        if (/^[1-9][0-9]*$/.test(held)) {
            if (held !== pid && pidAlive(Number(held), o)) return false;
            dropStale(file, held);
            continue;
        }
        if (i < 3) await wait(retryMs);
    }
    return false;
}

/* The gid of a group in /etc/group, or null. */
function groupId(name, read) {
    if (!name) return null;
    let text;
    try { text = (read || (() => fs.readFileSync('/etc/group', 'utf8')))(); } catch (e) { return null; }
    const line = String(text).split('\n').filter((l) => l.split(':')[0] === name)[0];
    const gid = line ? Number(line.split(':')[2]) : NaN;
    return gid > 0 && gid % 1 === 0 ? gid : null;
}
/* The service's directories: the app (another user) reads the state files and the backups' index, so the root, state
 * and backups are 0755; the log is 0750. Their files keep their own modes (backups and keys.json 0600, state 0644).
 * The run dir is the apps' way in: a real directory owned by root, root:<group> 2770. Whatever else holds its name (a
 * link, a file, a directory another user made) is removed or moved aside first, and nothing is chowned or chmodded
 * before lstat shows a root-owned directory. Without the group it stays root-only 0700, and the app cannot reach the
 * service: never world-writable. */
function prepare(p, o) {
    o = o || {};
    const f = o.fs || fs;
    const error = o.error || ((l) => console.error(l));
    [p.root, p.state, p.backups, p.log].forEach(mkdirp);
    [[p.root, 0o755], [p.state, 0o755], [p.backups, 0o755], [p.log, 0o750]].forEach((d) => f.chmodSync(d[0], d[1]));
    mkdirp(path.dirname(p.run));
    let s = null;
    try { s = f.lstatSync(p.run); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (s && (s.isSymbolicLink() || !s.isDirectory())) {
        error('coding: ' + p.run + ' was not a directory; it is removed');
        f.unlinkSync(p.run);
        s = null;
    } else if (s && s.uid !== 0) {
        const aside = p.run + '.bad.' + Date.now();
        error('coding: ' + p.run + ' belonged to uid ' + s.uid + '; it is moved to ' + aside);
        f.renameSync(p.run, aside);
        s = null;
    }
    if (!s) f.mkdirSync(p.run, 0o700);
    s = f.lstatSync(p.run);
    if (s.isSymbolicLink() || !s.isDirectory() || s.uid !== 0) throw new Error(p.run + ' is not a directory owned by root');
    const gid = (o.groupId || groupId)(p.group);
    if (gid === null) {
        f.chownSync(p.run, 0, 0);
        f.chmodSync(p.run, 0o700);
        error('coding: no group ' + JSON.stringify(p.group) + ' in /etc/group: ' + p.run +
            ' stays root-only (0700), so the Coding app cannot reach the service');
        return false;
    }
    f.chownSync(p.run, 0, gid);
    f.chmodSync(p.run, 0o2770);
    return true;
}

/* The loop: a request every 500 ms. The check after a head-unit reboot runs at the start and, while it cannot read the
 * module, again every 20 s for 10 minutes: only between jobs, and only when the app has no request waiting. Any other
 * outcome ends the tries, and so does a head unit that is restarting. A stop waits for the job in progress (its
 * automatic restore included; restore all stops before its next module); the runner's onIdle calls idle() when it ends.
 * A clean exit removes status.json, so the app shows the service as not running. */
function serve(r, o) {
    o = o || {};
    const exit = o.exit || ((code) => process.exit(code));
    const clock = o.clock || Date.now;
    const say = o.journal || ((l) => console.log(l));
    const retryMs = o.verifyRetryMs || 20000, forMs = o.verifyForMs || 600000;
    let stopping = false, running = false;
    let verifyUntil = r.pendingVerify() ? clock() + forMs : null, verifyAt = clock();
    async function next() {
        if (await r.tick()) return;
        if (verifyUntil === null || clock() < verifyAt) return;
        if (!r.pendingVerify()) { verifyUntil = null; return; }
        if (clock() > verifyUntil) {
            verifyUntil = null;
            say('coding: the check after the reboot still cannot read the module; it is tried again when the service starts');
            return;
        }
        verifyAt = clock() + retryMs;
        if (!(await r.verifyNow())) verifyUntil = null;
    }
    function step() {
        if (running || stopping) return Promise.resolve(false);
        running = true;
        return next().then(() => { running = false; return true; },
            (e) => { running = false; say('coding: ' + (e && e.message)); return true; });
    }
    function quit() {
        if (r.close) r.close();
        exit(0);
    }
    function stop() {
        if (stopping) return;
        stopping = true;
        if (!r.busy()) { quit(); return; }
        say('coding: stopping once the job in progress has ended');
    }
    function idle() { if (stopping) quit(); }
    (o.setInterval || setInterval)(step, o.tickMs || 500);
    return { step, stop, idle, stopping: () => stopping };
}

async function main() {
    if (process.argv[2] !== 'run') { console.error('usage: coding_tool.js run'); process.exit(2); }
    const p = paths();
    let held = false;
    try { held = await lock(p.lock); } catch (e) { console.error('coding: cannot take ' + p.lock + ': ' + e.message); process.exit(1); }
    if (!held) { console.error('coding: another instance holds ' + p.lock); process.exit(1); }
    process.on('exit', () => { if (readLock(p.lock) === String(process.pid)) { try { fs.unlinkSync(p.lock); } catch (e) { /* gone */ } } });
    try { prepare(p); } catch (e) { console.error('coding: ' + e.message); process.exit(1); }
    let svc = null;
    const r = createRunner({ p, onIdle: () => { if (svc) svc.idle(); }, stopping: () => !!(svc && svc.stopping()) });
    process.on('exit', () => r.exiting());
    svc = serve(r);
    process.on('SIGTERM', () => svc.stop());
}
if (require.main === module) main().catch((e) => { console.error('coding: ' + (e && e.stack || e)); process.exit(1); });
module.exports = { lock, pidAlive, readCmdline, groupId, prepare, serve };
