// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The tests' harness: test(name, fn), done(), and temp folders. Node 8. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
let passed = 0;
const failed = [];
async function test(name, fn) {
    try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { failed.push(name); console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
function done() {
    console.log(failed.length ? failed.length + ' failing' : 'all ' + passed + ' passing');
    if (failed.length) process.exitCode = 1;
}
function rmrf(p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory()) {
        try { fs.chmodSync(p, 0o700); } catch (e) { /* ours */ }
        fs.readdirSync(p).forEach((n) => rmrf(path.join(p, n)));
        fs.rmdirSync(p);
    } else {
        fs.unlinkSync(p);
    }
}
const made = [];
function tmpdir(tag) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fullview-' + (tag || 't') + '-'));
    made.push(d);
    return d;
}
process.on('exit', () => made.forEach(rmrf));
function mode(p) { return fs.statSync(p).mode & 0o7777; }
const ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
module.exports = { test, done, assert, eq: assert.deepStrictEqual, ok: assert.ok, rmrf, tmpdir, mode, ROOT };
