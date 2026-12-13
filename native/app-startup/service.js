// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The App startup service: the app's requests, the status it shows, and the saved settings applied at boot (before the
 * app manager starts) and again whenever mgu-deploy rewrites custom_apps.json. Settings: <root>/settings.json,
 * {autostart: {<app id>: autostart|manually}, memory_mb: <MB>|null}; written only by a request. */
const fs = require('fs');
const path = require('path');
const { writeJson, readJson, mkdirp } = require('./fsx.js');
const apps = require('./apps.js');
const mem = require('./memory.js');
const { parseRequest, claim } = require('./request.js');

const LOG_LINES = 200;
const DRIFT_MS = 30000, STATUS_MS = 5000;

function normal(s) {
    const out = { autostart: {}, memory_mb: null };
    if (s && s.autostart && typeof s.autostart === 'object' && !Array.isArray(s.autostart)) {
        Object.keys(s.autostart).forEach((k) => { if (apps.SWITCHABLE.indexOf(s.autostart[k]) >= 0) out.autostart[k] = s.autostart[k]; });
    }
    if (s && mem.CHOICES.indexOf(s.memory_mb) >= 0 && s.memory_mb !== mem.BMW_MB) out.memory_mb = s.memory_mb;
    return out;
}
function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function stampOf(file) {
    try { const s = fs.statSync(file); return [s.ino, s.size, +s.mtime].join(':'); } catch (e) { return null; }
}

function createService(p, o) {
    o = o || {};
    const now = o.now || (() => Date.now());
    const journal = o.journal || ((l) => console.log(l));
    const logged = [];
    let last = null, statusAt = 0, driftAt = 0, customStamp = stampOf(p.customApps);

    function log(line) {
        journal('app-startup: ' + line);
        logged.push(new Date(now()).toISOString() + ' ' + line);
        while (logged.length > LOG_LINES) logged.shift();
        try { mkdirp(p.log); fs.writeFileSync(path.join(p.log, 'app-startup.log'), logged.join('\n') + '\n'); } catch (e) { /* the journal has it */ }
    }
    function settings() { return normal(readJson(p.settings, null)); }
    function lockOpts(extra) { return { lockOpts: Object.assign({}, o.lockOpts, extra || {}) }; }

    function status() {
        const s = settings();
        const ca = apps.readCustomApps(p.customApps);
        const idx = apps.appIndex(p.oap);
        const use = mem.byUid(p.proc);
        const list = ca.ok ? Object.keys(ca.apps).sort().map((id) => {
            const i = has(idx, id) ? idx[id] : null;
            const cur = apps.startOf(ca.apps[id]);
            const u = i ? use[String(i.uid)] : null;
            return { id, version: i ? i.version : null, uid: i ? i.uid : null, now: cur,
                next: cur === 'lum' ? 'lum' : (has(s.autostart, id) ? s.autostart[id] : cur), def: i ? i.def : 'manually',
                saved: has(s.autostart, id) ? s.autostart[id] : null, running: !!(u && u.rssKb),
                rssMb: u ? Math.round(u.rssKb / 1024) : 0, swapMb: u ? Math.round(u.swapKb / 1024) : 0 };
        }) : [];
        const g = mem.readGroup(p.cgroup), avail = mem.availMb(p.proc);
        return { updated: now(), last, apps: list, customApps: ca.ok ? { ok: true } : { ok: false, error: ca.error },
            memory: g ? Object.assign({}, g, { availMb: avail, savedMb: s.memory_mb, bmwMb: mem.BMW_MB,
                choices: mem.CHOICES.map((mb) => ({ mb, why: mem.why(mb, g, avail) })) }) : null };
    }
    function writeStatus() {
        statusAt = now();
        try { writeJson(path.join(p.run, 'status.json'), status(), 0o644); } catch (e) { journal('app-startup: status not written: ' + e.message); }
    }

    async function autostart(a) {
        const ca = apps.readCustomApps(p.customApps);
        if (!ca.ok) return { ok: false, message: ca.error };
        const id = a.app;
        if (typeof id !== 'string' || !has(ca.apps, id)) return { ok: false, message: 'not an app from the Store: ' + String(id).slice(0, 64) };
        if (apps.startOf(ca.apps[id]) === 'lum') return { ok: false, message: id + ' starts on its own terms (lum): not switched' };
        if (typeof a.on !== 'boolean') return { ok: false, message: 'on must be true or false' };
        const type = a.on ? 'autostart' : 'manually';
        const idx = apps.appIndex(p.oap);
        writeJson(p.settings, apps.choose(settings(), id, type, has(idx, id) ? idx[id].def : 'manually'));
        const r = await apps.applyStartTypes(p, { [id]: type }, lockOpts());
        if (!r.ok) return { ok: false, message: r.error + ' (the choice is saved and is applied when it can be)' };
        customStamp = stampOf(p.customApps);
        return { ok: true, message: id + (a.on ? ' starts by itself' : ' starts only when opened') + ' from the next start of the iDrive' };
    }
    function memory(mb, keep) {
        const g = mem.readGroup(p.cgroup);
        const reason = mem.why(mb, g, mem.availMb(p.proc));
        if (reason) return { ok: false, message: mb + ' MB refused: ' + reason };
        let got;
        try { got = mem.setLimit(p.cgroup, mb); } catch (e) { return { ok: false, message: 'the kernel refused ' + mb + ' MB: ' + e.message }; }
        if (keep) {
            const s = settings();
            s.memory_mb = mb === mem.BMW_MB ? null : mb;
            writeJson(p.settings, s);
        }
        return { ok: true, message: 'memory for apps: ' + got + ' MB' +
            (keep ? (mb === mem.BMW_MB ? ' (BMW default; nothing kept)' : ', now and at every start') : ' until the next start') };
    }
    async function handle(req) {
        let r;
        try {
            if (req.action === 'autostart') r = await autostart(req.args);
            else if (req.action === 'memory') r = memory(req.args.mb, req.args.keep === true);
            else r = memory(mem.BMW_MB, true);
        } catch (e) {
            r = { ok: false, message: 'failed: ' + e.message };
        }
        last = { id: req.id, action: req.action, ok: r.ok, message: r.message };
        log(req.action + ': ' + (r.ok ? '' : 'FAILED: ') + r.message);
        return r;
    }

    async function reapply(boot) {
        const ca = apps.readCustomApps(p.customApps);
        if (!ca.ok) { log('start types: ' + ca.error); return; }
        const changes = {};
        apps.drift(ca.apps, settings().autostart).forEach((d) => { changes[d.id] = d.to; });
        if (!Object.keys(changes).length) return;
        const r = await apps.applyStartTypes(p, changes, lockOpts(boot ? { timeoutMs: 5000 } : {}));
        customStamp = stampOf(p.customApps);
        log(r.ok ? 'start types applied: ' + r.changed.map((id) => id + ' ' + changes[id]).join(', ') : 'start types: ' + r.error);
    }
    async function boot() {
        const s = settings();
        if (s.memory_mb !== null) {
            const g = mem.readGroup(p.cgroup);
            const reason = mem.why(s.memory_mb, g, Infinity);
            if (reason) log('memory for apps: ' + s.memory_mb + ' MB not set: ' + reason);
            else {
                try { log('memory for apps: ' + mem.setLimit(p.cgroup, s.memory_mb) + ' MB (kept setting)'); } catch (e) { log('memory for apps: ' + e.message); }
            }
        }
        await reapply(true);
    }
    /* One step of the loop (every 500 ms): a request, else the status every 5 s, else mgu-deploy's rewrites every 30 s. */
    async function tick(t) {
        const c = claim(p.run);
        if (c) {
            if (c.why) { last = { id: null, action: null, ok: false, message: 'bad request: ' + c.why }; log(last.message); }
            else {
                const q = parseRequest(c.text);
                if (q.req) await handle(q.req);
                else { last = { id: q.id || null, action: null, ok: false, message: 'bad request: ' + q.why }; log(last.message); }
            }
            writeStatus();
            return;
        }
        if ((t && t.force) || now() - driftAt >= DRIFT_MS) {
            driftAt = now();
            const st = stampOf(p.customApps);
            if ((t && t.force) || st !== customStamp) { customStamp = st; await reapply(false); }
        }
        if (now() - statusAt >= STATUS_MS) writeStatus();
    }
    function stop() { try { fs.unlinkSync(path.join(p.run, 'status.json')); } catch (e) { /* gone */ } }
    return { status, writeStatus, handle, boot, tick, stop };
}
module.exports = { createService, normal };
