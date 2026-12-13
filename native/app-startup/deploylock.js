// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* mgu-deploy's lock (/var/opt/mgu-deploy/lock), taken the way mgu-deploy takes it, so that neither writes
 * custom_apps.json while the other changes it. The lock is "<pid> <boot_id>\n", linked from a file already written, so it
 * never exists half written. A holder whose pid is gone, or from an earlier boot, is stale. Only the holder of
 * <lock>.break removes a stale lock, after reading it again; a .break older than 30 s is a leftover and goes. */
const fs = require('fs');

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
function bootId(o) {
    try { return String((o.readBootId || (() => fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')))()).trim(); } catch (e) { return ''; }
}
function alive(pid, o) {
    try { (o.kill || process.kill)(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function holder(file, o, boot) {
    let f;
    try { f = fs.readFileSync(file, 'utf8').trim().split(' '); } catch (e) { return { free: true }; }
    const pid = /^[1-9][0-9]*$/.test(f[0]) ? Number(f[0]) : 0;
    return { free: false, live: !!pid && f[1] === boot && alive(pid, o) };
}
function breakStale(file, o, boot) {
    const brk = file + '.break';
    try {
        fs.writeFileSync(brk, (o.pid || process.pid) + ' ' + boot + '\n', { flag: 'wx' });
    } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        try { if (Date.now() - fs.statSync(brk).mtime.getTime() > 30000) fs.unlinkSync(brk); } catch (e2) { /* gone */ }
        return;
    }
    try {
        const h = holder(file, o, boot);
        if (!h.free && !h.live) fs.unlinkSync(file);
    } catch (e) {
        /* gone already */
    } finally {
        try { fs.unlinkSync(brk); } catch (e) { /* gone */ }
    }
}
/* true when taken; false after timeoutMs with a live holder (or a breaker at work). */
async function acquire(file, o) {
    o = o || {};
    const pid = o.pid || process.pid, boot = bootId(o);
    const timeoutMs = o.timeoutMs === undefined ? 30000 : o.timeoutMs, stepMs = o.stepMs || 200;
    const mine = file + '.' + pid;
    fs.writeFileSync(mine, pid + ' ' + boot + '\n', { mode: 0o600 });
    const t0 = Date.now();
    try {
        for (;;) {
            try { fs.linkSync(mine, file); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
            const h = holder(file, o, boot);
            if (h.free) continue;
            if (!h.live) breakStale(file, o, boot);
            if (!holder(file, o, boot).free && Date.now() - t0 >= timeoutMs) return false;
            if (!holder(file, o, boot).free) await wait(stepMs);
        }
    } finally {
        try { fs.unlinkSync(mine); } catch (e) { /* gone */ }
    }
}
function release(file, o) {
    o = o || {};
    const pid = String(o.pid || process.pid);
    try {
        if (fs.readFileSync(file, 'utf8').trim().split(' ')[0] === pid) fs.unlinkSync(file);
    } catch (e) {
        /* not there */
    }
}
module.exports = { acquire, release };
