// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The package files agree with each other.  node apps/robertn_coding/tools/test_package.js */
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

assert.strictEqual(app.id, 'robertn_coding');
assert.strictEqual(pkg.name, app.id);
assert.strictEqual(rhmi.name, app.id);
assert.strictEqual(pkg.version, app.version);
assert.strictEqual(rhmi.version, app.version);
assert.strictEqual(ui.name, 'ST_OnlineApps_Coding');
const names = Object.keys(ui.components).map((id) => ui.components[id].name).sort();
const want = ['cdStatus', 'cdTitle'].concat(Array.from({ length: 12 }, (_, i) => 'cdRow' + (i + 1))).sort();
assert.deepStrictEqual(names, want);
Object.keys(ui.components).forEach((id) => assert.ok(new RegExp('component id="' + id + '" type="' + ui.components[id].type + '"').test(xml), id));
const texts = path.join(HERE, 'package/rhmiData/variantGroups/Common/texts');
fs.readdirSync(texts).forEach((f) => assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(texts, f))), { SID_CD_TITLE: 'Coding' }, f));
assert.ok(fs.existsSync(path.join(HERE, 'package/rhmiData/variantGroups/Common/images', rhmi.entryPoints[0].icon)));
const uuids = [rhmi.uuid, rhmi.stringBundleUuid, rhmi.resourceBundleUuid, rhmi.entryPoints[0].uuid];
const old = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'robertn_coding_test', 'package', 'rhmiData', 'application.json'))).application;
[old.uuid, old.stringBundleUuid, old.resourceBundleUuid, old.entryPoints[0].uuid].forEach((u) => assert.ok(uuids.indexOf(u) < 0, 'UUID shared with the Coding test: ' + u));
/* The app needs the service: "next" until `release.js stamp coding robertn_coding` resolves it to the service's x.y.z. */
const requires = json('release.json').requires;
const service = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'native', 'coding', 'component.json'), 'utf8')).version;
assert.deepStrictEqual(Object.keys(requires), ['coding']);
assert.ok(/^\d+\.\d+\.\d+$/.test(service), 'native/coding/component.json has no x.y.z version');
assert.ok(requires.coding === 'next' || requires.coding === service,
    'requires.coding is ' + JSON.stringify(requires.coding) + ', not "next" or the service\'s ' + service);
console.log('package OK');
