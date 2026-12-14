// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node apps/robertn_startup/tools/test_views.js   (after node tools/kit_stage.js apps/robertn_startup) */
const assert = require('assert');
const path = require('path');
const { previewer, problems } = require('../../../tools/kit_preview.js');
const { SHOTS } = require('./shots.js');

const JS = path.join(__dirname, '..', 'package', 'javascript');
const P = previewer(JS);
const G = require(path.join(JS, 'kit', 'gauges.js'));
const { Pages } = require(path.join(JS, 'page.js'));
const { Model } = require(path.join(JS, 'model.js'));
const views = require(path.join(JS, 'views.js'));

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
const noop = () => {};
const ACT = { tab: noop, toggle: noop, confirmOff: noop, cancel: noop, pick: noop, memory: noop, memoryDefault: noop };
/** The shot drawn: { png, targets, canvas, keys } */
function shoot(shot, own) {
    let n = 0;
    const m = new Model({ now: () => 1000, newId: () => 'id' + (++n) });
    if (shot.setup) shot.setup(m, shot.status);
    const pages = new Pages(G);
    const r = P.render((cv, t) => {
        const pg = pages.frame(cv, t);
        views.draw(pg, t, m.view(shot.status), ACT);
        pages.done(pg);
        return pg;
    }, { own });
    r.keys = r.targets.map((x) => x.key);
    return r;
}
const shot = (name) => SHOTS.find((s) => s.name === name);

SHOTS.forEach((s) => [true, false].forEach((own) => t(s.name + (own ? ' (kit)' : ' (software)') + ': drawn, nothing overlaps', () => {
    assert.deepStrictEqual(problems(shoot(s, own)), []);
})));

t('apps: a switch per app but the lum one', () => {
    const keys = shoot(shot('apps'), true).keys;
    ['ambient_config', 'cluster_themes', 'edrive', 'jap_sysmon'].forEach((id) => assert.ok(keys.indexOf('app:' + id) >= 0, id));
    assert.ok(keys.indexOf('app:odd') < 0);
});

t('apps: the card hides the list: only its two buttons', () => {
    assert.deepStrictEqual(shoot(shot('apps-card'), true).keys.sort(), ['card:cancel', 'card:off']);
});

t('apps: while asked, no switch is pressable', () => {
    assert.deepStrictEqual(shoot(shot('apps-asked'), true).keys.filter((k) => /^app:/.test(k)), []);
});

t('memory: the six choices and the three buttons', () => {
    assert.deepStrictEqual(shoot(shot('memory-picked'), true).keys.sort(),
        ['mb:1000', 'mb:1100', 'mb:1200', 'mb:1300', 'mb:1400', 'mb:1500', 'mem:bmw', 'mem:keep', 'mem:now']);
});

t('memory: a refused pick leaves For now and At every start off', () => {
    const keys = shoot(shot('memory-refused'), true).keys;
    assert.ok(keys.indexOf('mem:now') < 0 && keys.indexOf('mem:keep') < 0);
    assert.ok(keys.indexOf('mem:bmw') >= 0);
});

t('software path: the same targets make the ring', () => {
    assert.deepStrictEqual(shoot(shot('memory-picked'), false).keys.sort(), shoot(shot('memory-picked'), true).keys.sort());
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
