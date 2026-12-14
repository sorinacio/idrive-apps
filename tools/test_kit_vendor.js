// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node tools/test_kit_vendor.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { vendor, check } = require('./kit_vendor.js');

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
function put(root, rel, text) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
}
/* an upstream checkout: kit/ with what we take and what we leave */
function upstream() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-up-'));
    put(root, 'LICENSE', 'MIT\r\n');
    put(root, 'kit/platform/permissions.json', '{}\n');
    put(root, 'kit/runtime/mgu.js', 'a\r\nb\r\n');
    put(root, 'kit/runtime/fonts/bold.json', '{"x":1}\n');
    put(root, 'kit/runtime/locales/ru.json', '{}\n');
    put(root, 'kit/tools/build.py', 'print(1)\n');
    put(root, 'kit/tools/localize.py', '\n');
    put(root, 'kit/tools/pack_data.py', '\n');
    put(root, 'kit/tools/locale-revisions.json', '{}\n');
    put(root, 'kit/tools/make_icon.js', '\n');
    put(root, 'kit/tools/oapgen/gen.js', '\n');
    put(root, 'kit/tools/emu.js', 'left out\n');
    put(root, 'kit/renderd/README.md', 'left out\n');
    return root;
}

t('vendor copies the subset with LF, leaves the rest out, and lists every file', () => {
    const kit = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-')), 'kit');
    const r = vendor(upstream(), kit, { commit: 'abc' });
    assert.strictEqual(r.commit, 'abc');
    assert.strictEqual(fs.readFileSync(path.join(kit, 'runtime', 'mgu.js'), 'utf8'), 'a\nb\n');
    assert.ok(!fs.existsSync(path.join(kit, 'runtime', 'locales')));
    assert.ok(!fs.existsSync(path.join(kit, 'tools', 'emu.js')));
    assert.ok(!fs.existsSync(path.join(kit, 'renderd')));
    const up = JSON.parse(fs.readFileSync(path.join(kit, 'UPSTREAM.json'), 'utf8'));
    assert.strictEqual(up.commit, 'abc');
    assert.deepStrictEqual(Object.keys(up.files).sort(), ['LICENSE', 'platform/permissions.json', 'runtime/fonts/bold.json',
        'runtime/mgu.js', 'tools/build.py', 'tools/locale-revisions.json', 'tools/localize.py', 'tools/make_icon.js',
        'tools/oapgen/gen.js', 'tools/pack_data.py']);
    assert.deepStrictEqual(check(kit), []);
});

t('check names a changed, an extra and a missing file; CR LF reads as LF', () => {
    const kit = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-')), 'kit');
    vendor(upstream(), kit, { commit: 'abc' });
    fs.writeFileSync(path.join(kit, 'runtime', 'fonts', 'bold.json'), '{"x":1}\r\n');
    assert.deepStrictEqual(check(kit), [], 'a Windows checkout');
    fs.writeFileSync(path.join(kit, 'runtime', 'mgu.js'), 'a\nc\n');
    fs.writeFileSync(path.join(kit, 'runtime', 'mine.js'), 'x\n');
    fs.unlinkSync(path.join(kit, 'tools', 'build.py'));
    assert.deepStrictEqual(check(kit), ['changed: kit/runtime/mgu.js', 'missing: kit/tools/build.py', 'not upstream: kit/runtime/mine.js']);
});

t('kit/UPSTREAM.md is ours: not checked', () => {
    const kit = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-')), 'kit');
    vendor(upstream(), kit, { commit: 'abc' });
    fs.writeFileSync(path.join(kit, 'UPSTREAM.md'), '# notes\n');
    assert.deepStrictEqual(check(kit), []);
});

t('this repository\'s kit/ is the upstream one', () => {
    const kit = path.join(__dirname, '..', 'kit');
    assert.deepStrictEqual(check(kit), []);
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
