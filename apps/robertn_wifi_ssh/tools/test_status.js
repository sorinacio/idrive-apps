// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The SSH Wi-Fi page from the tool's status, and the package as the
 * release and the head unit read it.  node apps/robertn_wifi_ssh/tools/test_status.js */
const fs = require('fs');
const path = require('path');
const { page, STALE_MS } = require('../src/status_text.js');

let failed = 0, passed = 0;
function eq(got, want, what) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { passed++; return; }
    failed++;
    console.log(`FAIL ${what}\n  got  ${g}\n  want ${w}`);
}

const now = 1000000;
const open = { on: true, open: ['wlan0'], interface: 'wlan0', ip: '192.168.0.57', network: 'Home', kind: 'wifi', ports: [22, 2222], updated: now - 1000, error: null };

eq(page(null, now, null), { ticked: false, enabled: false, status: 'Off: the SSH over Wi-Fi tool is not running',
    address: 'Install it from the Store, then restart the head unit', network: '' }, 'no status: not running, the box off');
eq(page(Object.assign({}, open, { updated: now - STALE_MS - 1 }), now, null).enabled, false, 'an old status: not running');
eq(page(open, now, null), { ticked: true, enabled: true, status: 'On: open on wlan0', address: 'ssh root@192.168.0.57  (port 22 or 2222)',
    network: 'Network: Home (Wi-Fi)' }, 'open: where');
eq(page(Object.assign({}, open, { on: false, open: [] }), now, null), { ticked: false, enabled: true, status: 'Off', address: '', network: '' }, 'off');
eq(page(open, now, false), { ticked: false, enabled: true, status: 'Turning off…', address: '', network: '' }, 'a press on its way');
eq(page(open, now, true).status, 'On: open on wlan0', 'a press the tool has taken');
eq(page(Object.assign({}, open, { open: [] }), now, null).status, 'On, waiting for a network: connect the car to Wi-Fi in the Store', 'on, no uplink');
eq(page(Object.assign({}, open, { ip: null }), now, null).address, 'Address not known yet', 'open, no lease');
eq(page(Object.assign({}, open, { error: 'nft: busy' }), now, null).status, 'On, but: nft: busy', 'an error');
eq(page(Object.assign({}, open, { kind: 'rndis', network: 'Pixel' }), now, null).network, 'Network: Pixel (phone (USB))', 'USB tethering');

/* the package: every component the code names is on the page, both descriptions agree */
const APP = path.join(__dirname, '..');
const ui = JSON.parse(fs.readFileSync(path.join(APP, 'package', 'rhmiData', 'uiDescriptions', 'ID7', 'uiDescription.json'), 'utf8'));
const xml = fs.readFileSync(path.join(APP, 'package', 'rhmiData', 'uiDescriptions', 'ID7', 'application.xml'), 'utf8');
const src = fs.readFileSync(path.join(APP, 'src', 'robertn_wifi_ssh.js'), 'utf8');
const state = ui.containers['1'];
const names = Object.keys(state.components).map((id) => state.components[id].name);
const named = (src.match(/_NAME = '([^']+)'/g) || []).map((l) => /'([^']+)'/.exec(l)[1]);
eq(named.filter((n) => n !== state.name && names.indexOf(n) < 0), [], 'the code names only components of the page');
eq(Object.keys(state.components).filter((id) => xml.indexOf(`component id="${id}"`) < 0), [], 'application.xml has each component');
const appJson = JSON.parse(fs.readFileSync(path.join(APP, 'package', 'rhmiData', 'application.json'), 'utf8')).application;
const icon = path.join(APP, 'package', 'rhmiData', 'variantGroups', 'Common', 'images', appJson.entryPoints[0].icon);
eq(fs.existsSync(icon), true, 'the tile icon is there');
const texts = path.join(APP, 'package', 'rhmiData', 'variantGroups', 'Common', 'texts');
eq(fs.readdirSync(texts).filter((n) => !JSON.parse(fs.readFileSync(path.join(texts, n), 'utf8'))[appJson.entryPoints[0].textId]), [],
    'every language names the tile');
const m = JSON.parse(fs.readFileSync(path.join(APP, 'mgu-app.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package', 'package.json'), 'utf8'));
eq([m.id, m.version, appJson.name, appJson.version], [pkg.name, pkg.version, pkg.name, pkg.version], 'one id and version everywhere');
const requires = (src + fs.readFileSync(path.join(APP, 'src', 'status_text.js'), 'utf8')).match(/require\('\.\/[^']+'\)/g) || [];
eq(requires.map((r) => `src/${/\.\/([^']+)'/.exec(r)[1]}`).filter((f) => m.modules.indexOf(f) < 0), [], 'every module it requires is listed');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
