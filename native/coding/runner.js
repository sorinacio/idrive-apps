// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The app writes <run>/request (JSON, by rename); one job at a time; <run>/status.json says how it goes.
 * The run dir is writable by every app's group, so nothing in it is trusted: a request is claimed by rename, read only
 * as a small regular file without following a link or blocking, and checked before anything runs.
 * A job logs as it goes (its log file and the journal) and leaves <state>/job.json while it runs, so that a service
 * that died in a job says so when it starts again.
 * Once a job has sent the head unit its 11 01 (a result with `pending`), the head unit is going down with this service:
 * every later request is refused and nothing more is sent. The check after a head-unit reboot is the service's own
 * job: its result goes to `boot`, never to the app's `last`. */
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
const { createTransport } = require('./transport.js');
const { openDb } = require('./db.js');
const discovery = require('./discovery.js');
const jobs = require('./jobs.js');
const backup = require('./backup.js');
const mod = require('./module.js');
const { writeJson, readJson, mkdirp, stamp, hex2 } = require('./fsx.js');

const ACTIONS = ['scan', 'backup', 'code', 'restore', 'restore_all', 'verify'];
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;   /* the app's ids are 'r' + base 36 */
const MAX_REQUEST = 64 * 1024;
const STATUS_LINES = 200;
const RESTORED = 'restored to baseline';
const SKIPPED = 'no baseline: skipped';
const READ_ONLY = 'read only: skipped';

function addrOf(a) { return typeof a === 'number' && a % 1 === 0 && a >= 0 && a <= 0xff ? a : null; }
/* What the status says about a job the service did not finish. */
function stopped(job) {
    const action = ACTIONS.indexOf(job.action) >= 0 ? job.action : null;
    const addr = addrOf(job.addr);
    return { id: typeof job.id === 'string' && ID.test(job.id) ? job.id : null, action, ok: false,
        message: 'the service stopped during ' + (action || 'a job') + (addr !== null ? ' on ' + hex2(addr) : '') + '; scan and check the module' };
}
/* restore_all, from every result: what was restored, skipped, left to check after the reboot, and what failed. */
function restoreAllResult(r) {
    const res = r && Array.isArray(r.results) ? r.results : [];
    const restored = res.filter((x) => x.ok && !x.pending && x.message === RESTORED).length;
    const skipped = res.filter((x) => x.ok && x.message === SKIPPED).length;
    const readOnly = res.filter((x) => x.ok && x.message === READ_ONLY).length;
    const pending = res.some((x) => x.ok && x.pending);
    const failed = res.filter((x) => !x.ok);
    const skips = [];
    if (skipped) skips.push(skipped + ' skipped (no baseline)');
    if (readOnly) skips.push(readOnly + ' read only (skipped)');
    const skip = skips.join(', ');
    const parts = [];
    if (restored) parts.push(restored + ' module(s) restored' + (skip ? ', ' + skip : ''));
    else if (!failed.length && !pending) parts.push('every module matches its baseline' + (skip ? ', ' + skip : ''));
    else if (skip) parts.push(skip);
    if (pending) parts.push('head unit restarting; the check finishes after the reboot');
    failed.forEach((x) => parts.push((typeof x.addr === 'number' ? hex2(x.addr) : 'a module') + ': ' + x.message));
    return { ok: !failed.length && !(r && r.ok === false), message: parts.join('; ') };
}
/* {id, action, args}: an id of 1-64 [A-Za-z0-9_.:-] and a known action. Neither a bad id nor a bad action is echoed. */
function parseRequest(text) {
    let req;
    try { req = JSON.parse(text); } catch (e) { return { why: 'not JSON' }; }
    if (!req || typeof req !== 'object' || Array.isArray(req)) return { why: 'not an object' };
    if (typeof req.id !== 'string' || !ID.test(req.id)) return { why: 'bad id' };
    if (ACTIONS.indexOf(req.action) < 0) return { id: req.id, why: 'unknown action' };
    const args = req.args && typeof req.args === 'object' && !Array.isArray(req.args) ? req.args : {};
    return { req: { id: req.id, action: req.action, args } };
}
/* Removes a name in the run dir, whatever it is; what cannot be removed is moved out of the way. */
function discard(f) {
    try { fs.unlinkSync(f); return; } catch (e) { if (e.code === 'ENOENT') return; }
    try { fs.rmdirSync(f); return; } catch (e) { /* not empty */ }
    try { fs.renameSync(f, f + '.' + nodeCrypto.randomBytes(4).toString('hex') + '.bad'); } catch (e) { /* nothing more to try */ }
}
/* Takes <run>/request: renamed first, so a request the app writes meanwhile stays for the next tick; then read only as
 * a regular file of 64 KiB or less, never through a link, never blocking on a FIFO. null: there is none. */
function claim(run) {
    const file = path.join(run, 'request');
    const work = path.join(run, 'request.' + process.pid + '.work');
    try {
        fs.renameSync(file, work);
    } catch (e) {
        if (e.code === 'ENOENT') return null;
        discard(work);
        try { fs.renameSync(file, work); } catch (e2) {
            if (e2.code === 'ENOENT') return null;
            discard(file);
            return { why: 'it cannot be claimed' };
        }
    }
    let fd = null, text = null;
    try {
        fd = fs.openSync(work, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const s = fs.fstatSync(fd);
        if (s.isFile() && s.size <= MAX_REQUEST) {
            const buf = Buffer.alloc(MAX_REQUEST + 1);
            let n = 0;
            for (;;) {
                const k = fs.readSync(fd, buf, n, buf.length - n, null);
                if (k <= 0) break;
                n += k;
                if (n >= buf.length) break;
            }
            if (n <= MAX_REQUEST) text = buf.slice(0, n).toString('utf8');
        }
    } catch (e) {
        text = null;
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* closed */ } }
        discard(work);
    }
    return text === null ? { why: 'not a regular file of 64 KiB or less' } : { text };
}

function createRunner(o) {
    const p = o.p;
    const now = o.now || (() => new Date());
    const journal = o.journal || ((l) => console.log(l));
    const progressMs = o.progressMs === undefined ? 1000 : o.progressMs;
    const marker = path.join(p.state, 'job.json');
    const pendingFile = path.join(p.state, 'pending_verify.json');
    const statusFile = path.join(p.run, 'status.json');
    const st = { busy: false, job: null, last: null, updated: Date.now() };
    let current = null, restarting = false, closed = false, tries = 0;
    function say(l) { try { journal(l); } catch (e) { /* the journal is not worth a job */ } }
    function write() { if (closed) return; st.updated = Date.now(); writeJson(statusFile, st, 0o644); }
    function writeSafe() { try { write(); } catch (e) { /* a status write must not abort a job */ } }
    function readMarker() {
        let text;
        try { text = fs.readFileSync(marker, 'utf8'); } catch (e) { return null; }
        try { const j = JSON.parse(text); return j && typeof j === 'object' ? j : {}; } catch (e) { return {}; }
    }
    function dropMarker() { try { fs.unlinkSync(marker); } catch (e) { /* gone */ } }

    /* A job's outcome: the app's job in `last`; the boot check in `boot`, with its tries in this process and its time. */
    function outcome(boot, r) {
        if (!boot) { st.last = { id: r.id, action: r.action, ok: r.ok, message: r.message }; return; }
        st.boot = { ok: r.ok, message: r.message, tries, at: now().toISOString() };
        if (r.waiting) st.boot.waiting = true;
    }
    const left = readMarker();
    if (left) {
        const r = stopped(left);
        outcome(left.boot === true, r);
        say('coding: ' + r.message + (r.id ? ' (job ' + r.id + ')' : ''));
        dropMarker();
    }
    writeSafe();

    /* boot: the check after a head-unit reboot, run by the service. Resolves to true when it is worth another try. */
    async function run(req, boot) {
        const addr = addrOf(req.args.addr);
        const started = now();
        const file = path.join(p.log, stamp(started) + '-' + req.action + (addr !== null ? '-' + hex2(addr) : '') + '.txt');
        const lines = [];
        const job = { id: req.id, action: req.action, module: addr, step: 'starting', lines };
        /* Every line goes to the log file and the journal at once; the status keeps the last 200. */
        const record = (l) => {
            try { fs.appendFileSync(file, l + '\n'); } catch (e) { /* no log file is no reason to fail the job */ }
            say('[' + req.id + '] ' + l);
        };
        const log = (l) => {
            l = String(l);
            record(l);
            lines.push(l);
            if (lines.length > STATUS_LINES) lines.shift();
            job.step = l;
            writeSafe();
        };
        let shown = 0;
        const onProgress = (x) => {
            job.step = 'scanning ' + hex2(x);
            const t = Date.now();
            if (t - shown >= progressMs) { shown = t; writeSafe(); }
        };
        st.busy = true;
        st.job = job;
        current = { req, addr, file, boot: !!boot };
        if (boot) tries++;
        let retry = false;
        try { mkdirp(p.log); } catch (e) { /* the journal still has every line */ }
        record('started ' + req.action + (addr !== null ? ' on ' + hex2(addr) : '') + ' at ' + started.toISOString());
        try {
            const mk = { id: req.id, action: req.action, addr, started: started.toISOString() };
            if (boot) mk.boot = true;
            writeJson(marker, mk, 0o644);
        } catch (e) {
            say('[' + req.id + '] the job marker could not be written: ' + e.message);
        }
        writeSafe();
        let t = null;
        try {
            /* A check waiting for the head unit's reboot sends nothing: decided before any hmictl is started. */
            const early = req.action === 'verify' ? jobs.waitingForReboot(o.bootId ? { p, bootId: o.bootId } : { p }) : null;
            if (!early) t = createTransport({ hmictl: p.hmictl, spawn: o.spawn, replyMs: o.replyMs });
            const ctx = { t, db: early ? null : (o.openDb || openDb)(p.db), p, log, now, resetOpts: o.resetOpts, stopping: o.stopping };
            if (o.bootId) ctx.bootId = o.bootId;
            const a = req.args;
            const confirm = { critical_confirmed: a.critical_confirmed === true };
            let message, waiting = false;
            if (req.action === 'scan') {
                const r = await discovery.discover(ctx, Object.assign({ full: !!a.full, onProgress }, o.scanOpts || {}));
                message = r.modules.length + ' modules';
            } else if (req.action === 'backup') {
                if (addr === null) throw new Error('backup needs a module address');
                const m = readJson(path.join(p.state, hex2(addr) + '.json'));
                if (!m || !m.vin || !Array.isArray(m.cafds) || !m.cafds.length) throw new Error('module ' + hex2(addr) + ' has no known coding: scan first');
                const layouts = m.cafds.map((c) => ctx.db.layout(c.id, c.version));
                if (layouts.some((l) => !l)) throw new Error('no layout for this module');
                const pages = await mod.readPages(t, addr, layouts);
                message = 'saved ' + backup.save(p, backup.make({ vin: m.vin, addr, name: m.name, btld: m.btld, svkHex: m.svk }, layouts, pages,
                    await mod.readDid(t, addr, '37FE'), 'manual', now()), now());
            } else if (req.action === 'code') {
                const r = await jobs.code(ctx, addr, a.changes || [], confirm);
                if (r && r.pending) restarting = true;
                message = (r && r.message) || 'coded and verified';
            } else if (req.action === 'restore') {
                const r = await jobs.restore(ctx, addr, a.file, confirm);
                if (r && r.pending) restarting = true;
                message = (r && r.message) || 'restored and verified';
            } else if (req.action === 'restore_all') {
                const raw = await jobs.restoreAll(ctx, confirm);
                if (raw && raw.pending) restarting = true;
                const r = restoreAllResult(raw);
                if (!r.ok) throw new Error(r.message);
                message = r.message;
            } else {
                const r = early || await jobs.verifyPending(ctx);
                waiting = !!(r && r.waiting);
                if (r && r.ok === false && !waiting) throw new Error(r.message);
                message = r ? r.message : 'nothing to verify';
            }
            if (waiting) {
                log(message);
                outcome(boot, { id: req.id, action: req.action, ok: false, waiting: true, message });
            } else {
                outcome(boot, { id: req.id, action: req.action, ok: true, message });
                record('done: ' + message);
            }
        } catch (e) {
            const m = e && e.message ? e.message : String(e);
            log('failed: ' + m);
            retry = !!(e && e.retry === true);
            outcome(boot, { id: req.id, action: req.action, ok: false, message: m });
        } finally {
            if (t) { try { t.close(); } catch (e) { /* gone */ } }
            current = null;
            st.busy = false;
            st.job = null;
            writeSafe();
            dropMarker();
            if (o.onIdle) { try { o.onIdle(); } catch (e) { say('coding: ' + e.message); } }
        }
        return retry;
    }
    async function tick() {
        if (st.busy) return false;
        const c = claim(p.run);
        if (!c) return false;
        const r = c.why ? c : parseRequest(c.text);
        if (!r.req) {
            st.last = { id: r.id || null, action: null, ok: false, message: 'bad request: ' + r.why };
            say('coding: bad request: ' + r.why);
            writeSafe();
            return true;
        }
        if (restarting) {
            st.last = { id: r.req.id, action: r.req.action, ok: false, message: 'the head unit is restarting' };
            say('coding: [' + r.req.id + '] ' + r.req.action + ' refused: the head unit is restarting');
            writeSafe();
            return true;
        }
        await run(r.req);
        return true;
    }
    function pendingVerify() { return fs.existsSync(pendingFile); }
    /* The check after a head-unit reboot, called by the service itself; no transport when nothing is pending, nor once the
     * head unit is restarting. Resolves to true only when the module could not be read: worth another try. */
    async function verifyNow() {
        if (st.busy || restarting || !pendingVerify()) return false;
        return run({ id: 'boot', action: 'verify', args: {} }, true);
    }
    /* process 'exit' during a job (synchronous, best effort): the status says the job did not finish. The marker stays. */
    function exiting() {
        if (!st.busy || !current) return;
        outcome(current.boot, stopped({ id: current.req.id, action: current.req.action, addr: current.addr }));
        try { fs.appendFileSync(current.file, 'the service stopped\n'); } catch (e) { /* best effort */ }
        st.busy = false;
        st.job = null;
        writeSafe();
    }
    /* A clean exit: no status.json, so the app shows the service as not running. */
    function close() {
        closed = true;
        try { fs.unlinkSync(statusFile); } catch (e) { /* gone */ }
    }
    return { tick, verifyNow, pendingVerify, exiting, close, busy: () => st.busy, restarting: () => restarting, status: () => st, p };
}
module.exports = { createRunner, ACTIONS };
