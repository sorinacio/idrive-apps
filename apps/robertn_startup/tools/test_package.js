// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node apps/robertn_startup/tools/test_package.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { FILES, check } = require('../../../tools/kit_stage.js');
const vendor = require('../../../tools/kit_vendor.js');

const APP = path.join(__dirname, '..');
const PKG = path.join(APP, 'package');
const json = (rel) => JSON.parse(fs.readFileSync(path.join(PKG, rel), 'utf8'));
let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}

t('release.json: built by tools/build.js, needs the app-startup tool, iDrive 7', () => {
    const r = JSON.parse(fs.readFileSync(path.join(APP, 'release.json'), 'utf8'));
    assert.strictEqual(r.build, 'node tools/build.js');
    assert.ok(r.requires && r.requires['app-startup'], 'requires app-startup');
    assert.deepStrictEqual(r.mguHmi, ['ID7']);
    assert.strictEqual(r.uninstallable, true);
});

t('a kit app: no source package, no old shell', () => {
    assert.ok(!fs.existsSync(path.join(APP, 'mgu-app.json')));
    assert.ok(!fs.existsSync(path.join(APP, 'src')));
});

t('package.json: ours, local, started when opened, the kit\'s entry point', () => {
    const p = json('package.json');
    assert.strictEqual(p.name, 'robertn_startup');
    assert.strictEqual(p.main, 'javascript/app.js');
    assert.strictEqual(p.mguLocalOnly, true);
    assert.strictEqual(p.license, 'GPL-3.0-or-later');
    assert.strictEqual(p.mguAppStartType, undefined);
    assert.deepStrictEqual(p.files, FILES);
    assert.strictEqual(p.oapAppSettings.loggingId, 'APST');
});

t('one version everywhere the release writes it', () => {
    const v = json('package.json').version;
    assert.strictEqual(json('npm-shrinkwrap.json').version, v);
    assert.strictEqual(json('rhmiData/application.json').application.version, v);
    assert.strictEqual(json('javascript/kit/app-spec.json').version, v);
});

t('the modules: the app, its page and the kit; no oap-sdk', () => {
    ['app.js', 'model.js', 'views.js', 'page.js', 'service.js', 'kit/mgu.js', 'kit/gauges.js'].forEach((f) =>
        assert.ok(fs.existsSync(path.join(PKG, 'javascript', f)), f));
    assert.ok(!fs.existsSync(path.join(PKG, 'node_modules')));
});

t('the title and the icon the Store shows', () => {
    const app = json('rhmiData/application.json').application, ep = app.entryPoints[0];
    assert.strictEqual(json('rhmiData/variantGroups/Common/texts/en_GB.json')[ep.textId], 'App startup');
    const icon = fs.readFileSync(path.join(PKG, 'rhmiData', 'variantGroups', 'Common', 'images', ep.icon));
    assert.strictEqual(icon.slice(0, 8).toString('hex'), '89504e470d0a1a0a');
});

t('the kit is upstream\'s', () => {
    assert.deepStrictEqual(vendor.check(path.join(APP, '..', '..', 'kit')), []);
});

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
if (cp.spawnSync(python, ['--version']).status === 0) {
    t('package/ is what ui/, ui-shared/ and kit/ make', () => assert.deepStrictEqual(check(APP), []));
} else {
    console.log('SKIP the stage check: no ' + python);
}

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
