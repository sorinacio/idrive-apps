// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The Coding test page from the tool's status, and the package as the
 * release and the head unit read it.  node apps/robertn_coding_test/tools/test_page.js */
const fs = require('fs');
const path = require('path');
const { page, LINES } = require('../src/page.js');

let failed = 0, passed = 0;
function eq(got, want, what) {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) { passed++; return; }
    failed++;
    console.log(`FAIL ${what}\n  got  ${g}\n  want ${w}`);
}

const blank = Array(LINES).fill('');
eq(page(null, 0, null), { enabled: false, status: 'The Coding test (BDC) tool is not running: install it from the Store, then restart the head unit', lines: blank },
    'no tool: buttons off');
eq(page({ busy: false, action: null, lines: [], updated: 1 }, 2, null), { enabled: true, status: 'Ready. Nothing sent yet.', lines: blank }, 'ready');
const refused = ['-> 22 30 70', '<- 62 30 70 ...   read accepted', 'byte 14 = 09: 3 flashes', '-> 10 03', '<- 50 03 00 32 01 F4   session accepted',
    '-> 2E 30 70 ...', '<- 7F 2E 33   refused: security access denied', '-> 22 30 70', '<- 62 30 70 ...   read accepted', '-> 10 01',
    '<- 50 01 00 32 01 F4   session accepted', 'the BDC kept its coding'];
let p = page({ busy: false, action: 'write5', lines: refused, value: 1, updated: 1 }, 2, null);
eq([p.enabled, p.status], [true, 'Done: Try 5 flashes (3 flashes now)'], 'after the refused write');
eq(p.lines, refused.slice(-LINES).map((l) => l.replace(/\s+/g, ' ')), 'the last lines of the run, the refusal and the end among them');
eq(page({ busy: true, action: 'read', lines: [], updated: 1 }, 2, null), { enabled: false, status: 'Running: Read…', lines: blank }, 'running: buttons off');
eq(page({ busy: false, action: 'read', lines: [], updated: 1 }, 2, 'write3').status, 'Asked: Back to 3 flashes…', 'a press on its way');
eq(page({ busy: false, action: 'read', lines: ['x'.repeat(200)], updated: 1 }, 2, null).lines[0].length, 90, 'a long line cut to one row');

/* the package */
const APP = path.join(__dirname, '..');
const ui = JSON.parse(fs.readFileSync(path.join(APP, 'package', 'rhmiData', 'uiDescriptions', 'ID7', 'uiDescription.json'), 'utf8'));
const xml = fs.readFileSync(path.join(APP, 'package', 'rhmiData', 'uiDescriptions', 'ID7', 'application.xml'), 'utf8');
const src = fs.readFileSync(path.join(APP, 'src', 'robertn_coding_test.js'), 'utf8');
const state = ui.containers['1'];
const names = Object.keys(state.components).map((id) => state.components[id].name);
eq(['ctRead', 'ctWrite5', 'ctWrite3', 'ctStatus'].concat(Array.from({ length: LINES }, (_, i) => `ctLine${i + 1}`)).filter((n) => names.indexOf(n) < 0),
    [], 'every component the code names is on the page');
eq(src.indexOf(`'${state.name}'`) > 0, true, 'the code names the page\'s state');
eq(Object.keys(state.components).filter((id) => xml.indexOf(`component id="${id}"`) < 0), [], 'application.xml has each component');
const appJson = JSON.parse(fs.readFileSync(path.join(APP, 'package', 'rhmiData', 'application.json'), 'utf8')).application;
eq(fs.existsSync(path.join(APP, 'package', 'rhmiData', 'variantGroups', 'Common', 'images', appJson.entryPoints[0].icon)), true, 'the tile icon');
const m = JSON.parse(fs.readFileSync(path.join(APP, 'mgu-app.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(APP, 'package', 'package.json'), 'utf8'));
eq([m.id, m.version, appJson.name, appJson.version], [pkg.name, pkg.version, pkg.name, pkg.version], 'one id and version everywhere');
eq((src.match(/require\('\.\/[^']+'\)/g) || []).map((r) => `src/${/\.\/([^']+)'/.exec(r)[1]}`).filter((f) => m.modules.indexOf(f) < 0), [], 'its modules listed');
eq(/wifi|wssh/i.test(src), false, 'nothing of the app it was made from');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
