// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The tool runs on the MGU's node 8.16: no syntax or API newer than that in
 * the files it ships.  node native/fullview/test/test_node8.js */
const fs = require('fs');
const path = require('path');
const { test, done, ok } = require('./t.js');
const FORBIDDEN = [/\?\./, /\?\?/, /\.flat\(/, /\.flatMap\(/, /Object\.fromEntries/, /catch\s*\{/, /recursive\s*:/, /\{\s*\.\.\.\w/,
    /\bBigInt\b/, /fs\.promises/, /\.rmSync\(/, /copyFileSync/, /\.matchAll\(/, /\.replaceAll\(/, /\.at\(/, /#\w+\s*[=;(]/];
(async () => {
    const dir = path.join(__dirname, '..');
    const shipped = JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')).files
        .map((f) => f.from).filter((f) => /\.js$/.test(f));
    ok(shipped.length === 3, shipped.join(','));
    for (const f of shipped) {
        await test('node 8: ' + f, () => {
            const src = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/'(?:[^'\\\n]|\\.)*'/g, "''");
            FORBIDDEN.forEach((re) => ok(!re.test(src), f + ' uses ' + re));
        });
    }
    done();
})();
