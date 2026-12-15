// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Every test of the app, one after another (CI runs this one file).
 *
 *   node apps/robertn_fullview/tools/test.js
 */
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const tests = fs.readdirSync(__dirname).filter((n) => /^test_\w+\.js$/.test(n)).sort();
const failed = tests.filter((n) => {
    console.log(`--- ${n}`);
    const r = cp.spawnSync(process.execPath, [path.join(__dirname, n)], { stdio: 'inherit', timeout: 120000 });
    return r.status !== 0;
});
console.log(failed.length ? `FAILED: ${failed.join(', ')}` : `all ${tests.length} test files passed`);
process.exit(failed.length ? 1 : 0);
