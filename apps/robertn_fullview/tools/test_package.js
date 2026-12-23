// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The package as the release and the head unit read it.
 *
 *   node tools/test_package.js
 *
 * Covers: one id and version everywhere, 0.2.0 (a test build of the fork,
 * set by hand: an empty Unreleased over its CHANGELOG entry, then 0.1.1's
 * and 0.1.0's);
 * every module the code requires listed in
 * mgu-app.json, and only the SDK names it lists; cluster-render's clients
 * copied unmodified (their license headers kept); the page's components in
 * both descriptions; the tile's icon and its name in every language; the
 * app starts with the head unit and stays local; the SOME/IP proxies it
 * uses (the speed, the on-board computer, the stalk, the display
 * language); what it requires of the catalog.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..');
const REPO = path.join(APP, '..', '..');
const read = (p) => fs.readFileSync(path.join(APP, p), 'utf8');
const json = (p) => JSON.parse(read(p));

let checks = 0;
const ok = (cond, msg) => { checks++; assert(cond, msg); };
const eq = (got, want, msg) => { checks++; assert.deepStrictEqual(got, want, msg); };

const m = json('mgu-app.json');
const pkg = json('package/package.json');
const appJson = json('package/rhmiData/application.json').application;
const shrink = json('package/npm-shrinkwrap.json');
eq([m.id, m.version, appJson.name, appJson.version, shrink.name, shrink.version],
    ['robertn_fullview', '0.2.0', pkg.name, pkg.version, pkg.name, pkg.version], 'one id and version everywhere: robertn_fullview 0.2.0');
eq(pkg.name, 'robertn_fullview', 'the package');
const changelog = read('package/CHANGELOG.md').replace(/\r/g, '');
ok(/^# Changelog\n\n## Unreleased\n\n## 0\.2\.0\n\n\S[\s\S]*\n## 0\.1\.1\n\n\S[\s\S]*\n## 0\.1\.0\n\n\S/.test(changelog),
    'its CHANGELOG: an empty Unreleased, then 0.2.0\'s entry, 0.1.1\'s and 0.1.0\'s');

/* the modules */
eq(m.modules[0], 'src/robertn_fullview.js', 'the entry first');
m.modules.forEach((f) => ok(fs.existsSync(path.join(APP, f)), `${f} is there`));
const required = new Set(), sdk = new Set();
m.modules.forEach((f) => {
    const src = read(f);
    (src.match(/require\('[^']+'\)/g) || []).forEach((r) => {
        const name = /require\('([^']+)'\)/.exec(r)[1];
        if (name.indexOf('./') === 0) required.add(`src/${name.slice(2)}`);
        else if (name.indexOf('oap-sdk/') === 0) sdk.add(name);
    });
});
eq([...required].filter((f) => m.modules.indexOf(f) < 0), [], 'every module it requires is listed');
eq([...sdk].sort(), m.sdk.slice().sort(), 'the SDK names it requires, as listed');
['cluster_render_client.js', 'cluster_render_text.js'].forEach((f) => {
    const copy = read(`src/${f}`).replace(/\r/g, ''), orig = fs.readFileSync(path.join(REPO, 'native', 'cluster-render', 'js', f), 'utf8').replace(/\r/g, '');
    eq(copy === orig, true, `src/${f}: cluster-render's, unmodified`);
    ok(/^\/[/*] SPDX-License-Identifier: (MPL-2\.0|GPL-3\.0-or-later)\n.*Copyright \(C\) 2026 Robert Nisipeanu/.test(copy), `${f}: its license header`);
});

/* the page */
const ui = json('package/rhmiData/uiDescriptions/ID7/uiDescription.json');
const xml = read('package/rhmiData/uiDescriptions/ID7/application.xml');
const entry = read('src/robertn_fullview.js');
const state = ui.containers['1'];
const names = Object.keys(state.components).map((id) => state.components[id].name);
const named = (entry.match(/_NAME = '([^']+)'/g) || []).map((l) => /'([^']+)'/.exec(l)[1]);
eq(named.filter((n) => n !== state.name && names.indexOf(n) < 0), [], 'the code names only components of the page');
ok(named.indexOf(state.name) >= 0, 'and the page itself');
eq(Object.keys(state.components).filter((id) => xml.indexOf(`component id="${id}"`) < 0), [], 'application.xml has each component');
const icon = path.join(APP, 'package', 'rhmiData', 'variantGroups', 'Common', 'images', appJson.entryPoints[0].icon);
ok(fs.existsSync(icon) && fs.readFileSync(icon).slice(1, 4).toString() === 'PNG', 'the tile icon is there');
const texts = path.join(APP, 'package', 'rhmiData', 'variantGroups', 'Common', 'texts');
eq(fs.readdirSync(texts).filter((n) => !JSON.parse(fs.readFileSync(path.join(texts, n), 'utf8'))[appJson.entryPoints[0].textId]), [],
    'every language names the tile');
eq(JSON.parse(fs.readFileSync(path.join(texts, 'en_GB.json'), 'utf8'))[appJson.entryPoints[0].textId], 'Map on whole cluster',
    'its title (the release\'s): Map on whole cluster');
ok(/CarPlay or Android Auto map on the whole instrument cluster/.test(pkg.description), 'its description');

/* how it runs */
eq([pkg.mguAppStartType, pkg.mguLocalOnly, pkg.license], ['autostart', true, 'GPL-3.0-or-later'],
    'starts with the head unit (the BC button with the page closed), local only');
ok(pkg.files.indexOf('locales') >= 0 && pkg.files.indexOf('rhmiData') >= 0, 'ships its languages and its page');
const proxies = json('package/manifest.json').proxies;
const attrs = (iface) => (proxies[iface] && proxies[iface].attributes) || {};
eq(attrs('de.bmw.infotainment.vehicle.Vehicle2'), { statusCarSpeed2: 'rs' }, 'Vehicle2: the speed');
eq(attrs('de.bmw.infotainment.KombiIF'), { statusBordcomputerAverage: 'rs', statusBordcomputerElectricData: 'rs',
    statusBordcomputerTravelData: 'rs', statusRangeTankStatus: 'rs', displayRangeElectricVehicle: 'rs' }, 'KombiIF: the on-board computer');
eq(attrs('de.bmw.infotainment.drivingexcitement.Efficiencytainment2'), { statusChargeOfBatteryHybrid: 'rs' }, 'Efficiencytainment2: the battery');
eq(attrs('de.bmw.body.Light'), { IndicatorSteeringColumn: 's', IndicatorSteeringColumnComplete: 's' }, 'Light: the BC button on the stalk');
eq(attrs('de.bmw.infotainment.hmi.hmicontext.HMIContext'), { currentDisplayLanguage: 'rs' }, 'HMIContext: the display language');
const bcSrc = read('src/bc_widget.js');
const used = ['statusBordcomputerAverage', 'statusBordcomputerElectricData', 'statusBordcomputerTravelData', 'statusRangeTankStatus',
    'displayRangeElectricVehicle', 'statusChargeOfBatteryHybrid', 'IndicatorSteeringColumn', 'IndicatorSteeringColumnComplete'];
ok(used.every((f) => bcSrc.indexOf(`'${f}'`) >= 0), 'every field bc_widget.js reads is one the manifest grants');

/* the catalog */
const release = json('release.json');
eq(release, { build: 'node tools/build.js', requires: { 'cluster-render': '0.11.90', 'waze-on-cluster': '0.20.3', fullview: '0.1.0' },
    uninstallable: true, mguHmi: ['ID7'] },
    'requires cluster-render 0.11.90 (the fork\'s, with host_mask and host_layout), waze-on-cluster 0.20.3 (map layouts) and the fullview tool 0.1.0');

console.log(`test_package: ${checks} checks passed`);
