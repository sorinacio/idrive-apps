// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The apps' memory: BMW's oap-memory.service makes the cgroup oap.slice/nodejs.slice at every start with a 1000M limit
 * (2000M with swap); every iDrive app runs in it. The limit is raised only to one of CHOICES, never past memsw - 200 MB
 * or 1500 MB, and a raise only while the head unit keeps 400 MB free. */
const fs = require('fs');
const path = require('path');

const MB = 1048576;
const CHOICES = [1000, 1100, 1200, 1300, 1400, 1500];
const BMW_MB = 1000, MAX_MB = 1500, MEMSW_ROOM_MB = 200, KEEP_FREE_MB = 400;

function readNum(file) {
    try { const v = Number(fs.readFileSync(file, 'utf8').trim()); return isFinite(v) ? v : null; } catch (e) { return null; }
}
function toMb(b) { return b === null ? null : Math.round(b / MB); }
function readGroup(dir) {
    const limit = readNum(path.join(dir, 'memory.limit_in_bytes'));
    if (limit === null) return null;
    let swap = null;
    try {
        const m = /^swap (\d+)$/m.exec(fs.readFileSync(path.join(dir, 'memory.stat'), 'utf8'));
        swap = m ? Number(m[1]) : null;
    } catch (e) { swap = null; }
    return { limitMb: toMb(limit), usageMb: toMb(readNum(path.join(dir, 'memory.usage_in_bytes'))),
        maxMb: toMb(readNum(path.join(dir, 'memory.max_usage_in_bytes'))), failcnt: readNum(path.join(dir, 'memory.failcnt')),
        swapMb: toMb(swap), memswMb: toMb(readNum(path.join(dir, 'memory.memsw.limit_in_bytes'))) };
}
function availMb(proc) {
    try {
        const m = /^MemAvailable:\s+(\d+) kB/m.exec(fs.readFileSync(path.join(proc, 'meminfo'), 'utf8'));
        return m ? Math.round(Number(m[1]) / 1024) : null;
    } catch (e) { return null; }
}
/* Why mb cannot be set now, or null. */
function why(mb, g, avail) {
    if (typeof mb !== 'number' || CHOICES.indexOf(mb) < 0) return 'not one of ' + CHOICES.join(', ') + ' MB';
    if (!g) return 'the apps\' memory group is not there';
    const top = Math.min(MAX_MB, g.memswMb === null ? MAX_MB : g.memswMb - MEMSW_ROOM_MB);
    if (mb > top) return 'above ' + top + ' MB';
    const raise = mb - g.limitMb;
    if (raise > 0 && (avail === null || avail - raise < KEEP_FREE_MB)) {
        return 'the head unit would keep under ' + KEEP_FREE_MB + ' MB free (' + (avail === null ? 'unknown' : avail + ' MB') + ' free now)';
    }
    return null;
}
function setLimit(dir, mb) {
    fs.writeFileSync(path.join(dir, 'memory.limit_in_bytes'), String(mb * MB));
    const g = readGroup(dir);
    return g ? g.limitMb : null;
}
/* Every process's resident and swapped memory, summed per uid (an app's processes run with its uid). */
function byUid(proc) {
    const out = {};
    let pids = [];
    try { pids = fs.readdirSync(proc).filter((d) => /^\d+$/.test(d)); } catch (e) { return out; }
    pids.forEach((pid) => {
        let st;
        try { st = fs.readFileSync(path.join(proc, pid, 'status'), 'utf8'); } catch (e) { return; }
        const uid = /^Uid:\s+(\d+)/m.exec(st);
        if (!uid) return;
        const kb = (k) => { const m = new RegExp('^' + k + ':\\s+(\\d+) kB', 'm').exec(st); return m ? Number(m[1]) : 0; };
        const u = out[uid[1]] || (out[uid[1]] = { rssKb: 0, swapKb: 0 });
        u.rssKb += kb('VmRSS');
        u.swapKb += kb('VmSwap');
    });
    return out;
}
module.exports = { MB, CHOICES, BMW_MB, MAX_MB, readGroup, availMb, why, setLimit, byUid };
