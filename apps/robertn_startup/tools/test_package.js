// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The package files agree with each other.  node apps/robertn_startup/tools/test_package.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const HERE = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
const json = (p) => JSON.parse(read(p));

const app = json('mgu-app.json');
const pkg = json('package/package.json');
const rhmi = json('package/rhmiData/application.json').application;
const ui = json('package/rhmiData/uiDescriptions/ID7/uiDescription.json').containers['1'];
const xml = read('package/rhmiData/uiDescriptions/ID7/application.xml');

assert.strictEqual(app.id, 'robertn_startup');
assert.strictEqual(pkg.name, app.id);
assert.strictEqual(rhmi.name, app.id);
assert.strictEqual(pkg.version, app.version);
assert.strictEqual(rhmi.version, app.version);
assert.strictEqual(pkg.mguAppStartType, undefined, 'App startup itself starts only when opened');
assert.strictEqual(ui.name, 'ST_OnlineApps_AppStartup');
const names = Object.keys(ui.components).map((id) => ui.components[id].name).sort();
const want = ['suStatus', 'suTitle'].concat(Array.from({ length: 12 }, (_, i) => 'suRow' + (i + 1))).sort();
assert.deepStrictEqual(names, want);
Object.keys(ui.components).forEach((id) => assert.ok(new RegExp('component id="' + id + '" type="' + ui.components[id].type + '"').test(xml), id));
const texts = path.join(HERE, 'package/rhmiData/variantGroups/Common/texts');
fs.readdirSync(texts).forEach((f) => assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(texts, f))), { SID_SU_TITLE: 'App startup' }, f));
assert.ok(fs.existsSync(path.join(HERE, 'package/rhmiData/variantGroups/Common/images', rhmi.entryPoints[0].icon)));
const uuids = [rhmi.uuid, rhmi.stringBundleUuid, rhmi.resourceBundleUuid, rhmi.entryPoints[0].uuid];
['robertn_coding', 'robertn_coding_test', 'robertn_waze_cluster', 'robertn_wifi_ssh'].forEach((other) => {
    const o = JSON.parse(fs.readFileSync(path.join(HERE, '..', other, 'package', 'rhmiData', 'application.json'))).application;
    [o.uuid, o.stringBundleUuid, o.resourceBundleUuid, o.entryPoints[0].uuid].forEach((u) => assert.ok(uuids.indexOf(u) < 0, 'UUID shared with ' + other + ': ' + u));
});
const requires = json('release.json').requires;
const service = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'native', 'app-startup', 'component.json'), 'utf8')).version;
assert.deepStrictEqual(Object.keys(requires), ['app-startup']);
assert.ok(requires['app-startup'] === 'next' || requires['app-startup'] === service);
console.log('package OK');
