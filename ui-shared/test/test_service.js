// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node ui-shared/test/test_service.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { link } = require('../service.js');

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));

t('no status: null; a broken one: null with its text; a good one: parsed', () => {
    const d = dir(), s = link(d);
    assert.deepStrictEqual(s.read(), { text: null, status: null });
    fs.writeFileSync(path.join(d, 'status.json'), '{"upd');
    assert.deepStrictEqual(s.read(), { text: '{"upd', status: null });
    fs.writeFileSync(path.join(d, 'status.json'), '{"updated":5}');
    assert.deepStrictEqual(s.read(), { text: '{"updated":5}', status: { updated: 5 } });
});

t('send writes the request by rename and leaves no temp file', () => {
    const d = dir(), s = link(d);
    assert.strictEqual(s.send({ id: 'r1', action: 'memory_default', args: {} }), true);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(d, 'request'), 'utf8')), { id: 'r1', action: 'memory_default', args: {} });
    assert.deepStrictEqual(fs.readdirSync(d), ['request']);
});

t('send into a folder that is not there: false', () => {
    assert.strictEqual(link(path.join(dir(), 'gone')).send({ id: 'r1' }), false);
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
