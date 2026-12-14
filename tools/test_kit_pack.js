// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node tools/test_kit_pack.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { packApp } = require('./kit_pack.js');

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
function tarNames(file) {
    const raw = zlib.gunzipSync(fs.readFileSync(file)), names = [];
    for (let off = 0; off + 512 <= raw.length;) {
        const h = raw.slice(off, off + 512);
        if (h.every((b) => b === 0)) break;
        const name = h.slice(0, 100).toString('utf8').replace(/\0.*$/, '');
        const prefix = h.slice(345, 500).toString('utf8').replace(/\0.*$/, '');
        const size = parseInt(h.slice(124, 136).toString('utf8').replace(/\0.*$/, '').trim(), 8) || 0;
        names.push(prefix ? prefix + '/' + name : name);
        off += 512 + Math.ceil(size / 512) * 512;
    }
    return names;
}
function app(tree) {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-pack-')), 'robertn_x');
    const pkg = path.join(dir, tree || 'package');
    fs.mkdirSync(path.join(pkg, 'javascript'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'robertn_x', version: '1.2.3',
        files: ['javascript', 'package.json'], mguLocalOnly: true }, null, 2) + '\n');
    fs.writeFileSync(path.join(pkg, 'javascript', 'app.js'), '1;\n');
    return dir;
}

t('packs package/ into <id>@<version>.tgz, flat, the same bytes each time', () => {
    const dir = app();
    const r = packApp(dir);
    assert.deepStrictEqual(r, { artifact: 'robertn_x@1.2.3.tgz', files: 2 });
    const file = path.join(dir, r.artifact);
    assert.deepStrictEqual(tarNames(file).sort(), ['javascript/app.js', 'package.json']);
    const first = fs.readFileSync(file);
    packApp(dir);
    assert.ok(fs.readFileSync(file).equals(first));
});

t('in a release build the tree is <id>@<version>/', () => {
    const dir = app('robertn_x@1.2.3');
    assert.strictEqual(packApp(dir).artifact, 'robertn_x@1.2.3.tgz');
});

t('a package of another name is refused', () => {
    const dir = app();
    fs.writeFileSync(path.join(dir, 'package', 'package.json'), '{ "name": "other", "version": "1.0.0", "files": [] }\n');
    assert.throws(() => packApp(dir), /other/);
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
