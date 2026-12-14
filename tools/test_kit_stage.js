// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node tools/test_kit_stage.js   (needs Python 3: PYTHON, else python3 / python on Windows) */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { stage, check, FILES } = require('./kit_stage.js');

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
if (cp.spawnSync(python, ['--version']).status !== 0) {
    console.log('SKIP: no ' + python);
    process.exit(0);
}
let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
function fixture() {
    const app = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-app-')), 'robertn_fixture');
    fs.mkdirSync(path.join(app, 'ui'), { recursive: true });
    fs.mkdirSync(path.join(app, 'package'));
    fs.writeFileSync(path.join(app, 'ui', 'app.json'), JSON.stringify({
        id: 'robertn_fixture', title: 'Fixture', description: 'A fixture', vendor: 'sorinacio', loggingId: 'FIXT',
        iconGlyph: 'sliders', mguHmi: ['ID7'],
        screens: [{ name: 'MAIN', kind: 'canvas', title: 'Fixture', buttons: [['BTN_SETTINGS', 'Settings']] }],
        settings: [{ key: 'theme', label: 'Colour theme', type: 'choice', default: 'm_tricolour', options: [['m_tricolour', 'M Tricolour']] }],
    }, null, 2));
    fs.writeFileSync(path.join(app, 'ui', 'main.js'), '\'use strict\';\r\nrequire(\'./kit/mgu\');\r\n');
    fs.writeFileSync(path.join(app, 'package', 'package.json'), '{ "name": "robertn_fixture", "version": "2.3.4" }\n');
    fs.writeFileSync(path.join(app, 'package', 'CHANGELOG.md'), '# Changelog\n\n## 2.3.4\n\nFirst.\n');
    fs.writeFileSync(path.join(app, 'package', 'LICENSE'), 'GPL\n');
    return app;
}
const read = (app, rel) => fs.readFileSync(path.join(app, 'package', rel), 'utf8');

const app = fixture();
stage(app);

t('the tree: package.json ours, the version the release wrote, no oap-sdk', () => {
    const pkg = JSON.parse(read(app, 'package.json'));
    assert.strictEqual(pkg.name, 'robertn_fixture');
    assert.strictEqual(pkg.version, '2.3.4');
    assert.strictEqual(pkg.main, 'javascript/app.js');
    assert.strictEqual(pkg.mguLocalOnly, true);
    assert.strictEqual(pkg.license, 'GPL-3.0-or-later');
    assert.strictEqual(pkg.author, 'sorinacio');
    assert.strictEqual(pkg.description, 'A fixture');
    assert.deepStrictEqual(pkg.files, FILES);
    assert.strictEqual(pkg.mguAppStartType, undefined, 'started when opened');
    assert.ok(!fs.existsSync(path.join(app, 'package', 'node_modules')));
    FILES.forEach((f) => assert.ok(fs.existsSync(path.join(app, 'package', f)), f));
});

t('the modules: main.js as app.js with LF, the shared page layer beside it, the kit under kit/', () => {
    assert.strictEqual(read(app, 'javascript/app.js'), '\'use strict\';\nrequire(\'./kit/mgu\');\n');
    fs.readdirSync(path.join(__dirname, '..', 'ui-shared')).filter((n) => /\.js$/.test(n))
        .forEach((n) => assert.ok(fs.existsSync(path.join(app, 'package', 'javascript', n)), n));
    assert.ok(fs.existsSync(path.join(app, 'package', 'javascript', 'kit', 'mgu.js')));
});

t('the versioned files are written as the release writes them; CHANGELOG and LICENSE kept', () => {
    ['package.json', 'npm-shrinkwrap.json', 'rhmiData/application.json', 'javascript/kit/app-spec.json'].forEach((rel) => {
        const text = read(app, rel);
        assert.strictEqual(text, JSON.stringify(JSON.parse(text), null, 2) + '\n', rel);
    });
    assert.strictEqual(JSON.parse(read(app, 'javascript/kit/app-spec.json')).version, '2.3.4');
    assert.strictEqual(JSON.parse(read(app, 'rhmiData/application.json')).application.version, '2.3.4');
    assert.strictEqual(read(app, 'CHANGELOG.md'), '# Changelog\n\n## 2.3.4\n\nFirst.\n');
    assert.strictEqual(read(app, 'LICENSE'), 'GPL\n');
});

t('check: nothing after a stage, even with CR LF; a changed module named', () => {
    assert.deepStrictEqual(check(app), []);
    const f = path.join(app, 'package', 'javascript', 'kit', 'gauges.js');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\n/g, '\r\n'));
    assert.deepStrictEqual(check(app), [], 'a Windows checkout');
    fs.writeFileSync(path.join(app, 'ui', 'main.js'), '\'use strict\';\n// changed\n');
    assert.deepStrictEqual(check(app), ['changed: javascript/app.js']);
});

t('a module named like a shared one is refused', () => {
    const a = fixture();
    fs.writeFileSync(path.join(a, 'ui', 'page.js'), '\n');
    assert.throws(() => stage(a), /shared module/);
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
