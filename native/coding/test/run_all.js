// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node native/coding/test/run_all.js  — every test file, in its own process */
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const files = fs.readdirSync(__dirname).filter((f) => /^test_.*\.js$/.test(f)).sort();
const pre = process.execArgv.filter((a) => a === '-r' || /no_bigint/.test(a));
let bad = 0;
for (const f of files) {
    console.log('== ' + f);
    const r = cp.spawnSync(process.execPath, pre.concat([path.join(__dirname, f)]), { stdio: 'inherit' });
    if (r.status !== 0) bad++;
}
console.log(bad ? bad + ' file(s) failing' : 'all files passing');
process.exitCode = bad ? 1 : 0;
