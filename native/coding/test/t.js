// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const assert = require('assert');
let passed = 0;
const failed = [];
async function test(name, fn) {
    try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { failed.push(name); console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
function done() {
    console.log(failed.length ? failed.length + ' failing' : 'all ' + passed + ' passing');
    if (failed.length) process.exitCode = 1;
}
module.exports = { test, done, assert, eq: assert.deepStrictEqual, ok: assert.ok };
