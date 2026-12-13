// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, done, eq, ok } = require('./t.js');
const mem = require('../memory.js');

const MB = 1048576;
function group(o) {
    o = o || {};
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-cg-'));
    const w = (f, v) => fs.writeFileSync(path.join(dir, f), String(v) + '\n');
    w('memory.limit_in_bytes', (o.limit || 1000) * MB);
    w('memory.usage_in_bytes', 977 * MB);
    w('memory.max_usage_in_bytes', 1000 * MB);
    w('memory.failcnt', 125214);
    w('memory.memsw.limit_in_bytes', (o.memsw || 2000) * MB);
    fs.writeFileSync(path.join(dir, 'memory.stat'), 'cache 26214400\nrss 955252736\nswap 372244480\nmapped_file 0\n');
    return dir;
}
function proc() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-startup-proc-'));
    fs.writeFileSync(path.join(dir, 'meminfo'), 'MemTotal:        5779464 kB\nMemFree:          103360 kB\nMemAvailable:    1633708 kB\n');
    [[101, 12245, 68608, 11264], [102, 12245, 1024, 0], [103, 0, 5000, 0], [104, 12230, 39936, 19456]].forEach((x) => {
        fs.mkdirSync(path.join(dir, String(x[0])));
        fs.writeFileSync(path.join(dir, String(x[0]), 'status'), 'Name:\tnode\nUid:\t' + x[1] + '\t' + x[1] + '\t' + x[1] + '\t' + x[1] +
            '\nVmRSS:\t' + x[2] + ' kB\nVmSwap:\t' + x[3] + ' kB\n');
    });
    fs.mkdirSync(path.join(dir, '105'));   /* a process that ended: no status */
    fs.mkdirSync(path.join(dir, 'self'));
    return dir;
}

(async () => {
    await test('readGroup in MB; null without the group', async () => {
        eq(mem.readGroup(group()), { limitMb: 1000, usageMb: 977, maxMb: 1000, failcnt: 125214, swapMb: 355, memswMb: 2000 });
        eq(mem.readGroup(path.join(os.tmpdir(), 'no-such-group-dir')), null);
    });
    await test('availMb from meminfo', async () => {
        eq(mem.availMb(proc()), 1595);
        eq(mem.availMb(path.join(os.tmpdir(), 'no-proc')), null);
    });
    await test('why: choices, memsw room, the 1500 cap, the free-memory rule; lowering is always allowed', async () => {
        const g = mem.readGroup(group());
        eq(mem.why(1200, g, 1595), null);
        eq(mem.why(1500, g, 1595), null);
        ok(/not one of/.test(mem.why(1250, g, 1595)));
        ok(/not one of/.test(mem.why('1200', g, 1595)));
        ok(/not there/.test(mem.why(1200, null, 1595)));
        ok(/under 400 MB free/.test(mem.why(1300, g, 650)));
        eq(mem.why(1200, g, 600), null);
        ok(/under 400 MB free/.test(mem.why(1200, g, null)));
        ok(/above 1300 MB/.test(mem.why(1400, mem.readGroup(group({ memsw: 1500 })), 1595)));
        eq(mem.why(1000, mem.readGroup(group({ limit: 1400 })), 0), null);
    });
    await test('setLimit writes bytes and reads back', async () => {
        const dir = group();
        eq(mem.setLimit(dir, 1200), 1200);
        eq(fs.readFileSync(path.join(dir, 'memory.limit_in_bytes'), 'utf8').trim(), String(1200 * MB));
    });
    await test('byUid: RSS and swap summed per uid', async () => {
        const u = mem.byUid(proc());
        eq(u['12245'], { rssKb: 69632, swapKb: 11264 });
        eq(u['12230'], { rssKb: 39936, swapKb: 19456 });
        eq(u['0'], { rssKb: 5000, swapKb: 0 });
    });
    done();
})();
