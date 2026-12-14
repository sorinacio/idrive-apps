// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* node ui-shared/test/test_page.js */
const assert = require('assert');
const { Pages } = require('../page.js');

let failed = 0, passed = 0;
function t(name, fn) {
    try { fn(); passed++; } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && e.stack || e)); }
}
/* a Recorder stand-in: it keeps the targets and what was drawn */
function canvas(own) {
    const cv = { own, targets: [], drawn: [], scroll: false };
    cv.target = (x, y, w, h, run, key) => { cv.targets.push({ x, y, w, h, run, key }); return cv; };
    ['roundRect', 'strokeRoundRect', 'circle', 'clip', 'noclip', 'fillRect'].forEach((m) => { cv[m] = () => cv; });
    cv.text = (s, x, y) => { cv.drawn.push({ s: String(s), x, y }); return cv; };
    cv.textWidth = (s, size) => String(s).length * size * 0.5;
    return cv;
}
const G = {
    withAlpha: (c) => c,
    button(cv, t, x, y, w, h, label, run, o) { const ww = w || 100; if (run && !o.busy) cv.target(x, y, ww, h, run, o.key, 6); return ww; },
};
const T = { accent: '#f00', text: '#fff', dim: '#888' };
const rows = (n) => Array.from({ length: n }, (_, i) => i);

t('where the kit runs the screen: buttons, switches and rows are the kit\'s targets', () => {
    const pages = new Pages(G), cv = canvas(true), pg = pages.frame(cv, T);
    let pressed = null;
    pg.button(10, 10, 0, 40, 'Scan', () => { pressed = 'scan'; }, { key: 'scan' });
    pg.toggle(200, 10, true, () => { pressed = 'sw'; }, { key: 'sw' });
    pg.button(400, 10, 0, 40, 'Busy', () => {}, { key: 'busy', busy: true });
    pages.done(pg);
    assert.deepStrictEqual(cv.targets.map((x) => x.key), ['scan', 'sw']);
    cv.targets[1].run();
    assert.strictEqual(pressed, 'sw');
    assert.deepStrictEqual(pg.ring, [], 'no ring of its own');
});

t('kit: a list draws only the rows in view, cuts their targets to the box, and tells the kit it scrolls', () => {
    const pages = new Pages(G), cv = canvas(true), pg = pages.frame(cv, T);
    const drawn = [];
    pages.state('l').y = 30;   // scrolled 30 px: row 0 shows 20 px, row 5 starts at 50 + 250 - 30
    pg.list('l', { x: 0, y: 50, w: 500, h: 200 }, 50, rows(10), (r, i, y) => { drawn.push(i); pg.target(0, y, 400, 50, 'row' + i, () => {}); });
    assert.deepStrictEqual(drawn, [0, 1, 2, 3, 4]);
    assert.deepStrictEqual(cv.targets.map((x) => x.key), ['row0', 'row1', 'row2', 'row3', 'row4']);
    assert.deepStrictEqual([cv.targets[0].y, cv.targets[0].h], [50, 20], 'row 0 cut to the box');
    assert.ok(cv.scroll && cv.scroll.y === 50 && cv.scroll.bar, 'cv.scroll set');
});

t('kit: a row with under 20 px in view gets no target', () => {
    const pages = new Pages(G), cv = canvas(true), pg = pages.frame(cv, T);
    pages.state('l').y = 35;
    pg.list('l', { x: 0, y: 50, w: 500, h: 200 }, 50, rows(10), (r, i, y) => pg.target(0, y, 400, 50, 'row' + i, () => {}));
    assert.strictEqual(cv.targets[0].key, 'row1', 'row 0 shows 15 px');
});

t('kit: scroll moves the last list that scrolls, within its ends', () => {
    const pages = new Pages(G), cv = canvas(true), pg = pages.frame(cv, T);
    pg.list('l', { x: 0, y: 0, w: 500, h: 200 }, 50, rows(10), () => {});
    pages.done(pg);
    assert.strictEqual(pages.scroll(120), true);
    assert.strictEqual(pages.state('l').y, 120);
    assert.strictEqual(pages.scroll(1000), true);
    assert.strictEqual(pages.state('l').y, 300, '10 rows of 50 in 200 px: 300 at most');
    assert.strictEqual(pages.scroll(10), false, 'at the end');
});

t('elsewhere: the targets make a ring in the order drawn; Next and Select press the focused one', () => {
    const pages = new Pages(G), cv = canvas(false), pg = pages.frame(cv, T);
    const pressed = [];
    pg.button(10, 10, 0, 40, 'One', () => pressed.push('one'), { key: 'one' });
    pg.button(200, 10, 0, 40, 'Busy', () => pressed.push('busy'), { key: 'busy', busy: true });
    pg.toggle(400, 10, false, () => pressed.push('sw'), { key: 'sw' });
    pages.done(pg);
    assert.deepStrictEqual(cv.targets, [], 'none to the kit');
    assert.deepStrictEqual(pg.ring.map((x) => x.key), ['one', 'sw']);
    pages.press();
    assert.ok(pages.move(1));
    pages.press();
    assert.ok(pages.move(1), 'wraps');
    pages.press();
    assert.deepStrictEqual(pressed, ['one', 'sw', 'one']);
});

t('elsewhere: the focus stays on its key when the ring changes, and its frame is drawn', () => {
    const pages = new Pages(G);
    let pg = pages.frame(canvas(false), T);
    ['a', 'b', 'c'].forEach((k, i) => pg.target(i * 100, 0, 90, 40, k, () => {}));
    pages.done(pg);
    pages.move(2);                                   // on c
    pg = pages.frame(canvas(false), T);
    ['b', 'c'].forEach((k, i) => pg.target(i * 100, 0, 90, 40, k, () => {}));
    pages.done(pg);
    assert.strictEqual(pages.focused().key, 'c');
});

t('elsewhere: a list scrolls to the focused row', () => {
    const pages = new Pages(G);
    const frame = () => {
        const pg = pages.frame(canvas(false), T);
        pg.list('l', { x: 0, y: 100, w: 500, h: 200 }, 50, rows(20), (r, i, y) => pg.target(0, y, 400, 50, 'row' + i, () => {}));
        pages.done(pg);
        return pg;
    };
    let pg = frame();
    assert.strictEqual(pg.ring.length, 20, 'every row is in the ring');
    pages.move(9);                                   // row 9: 450..500 in the list, 200 px shown
    pg = frame();
    assert.strictEqual(pages.state('l').y, 300);
    const r9 = pg.ring.find((x) => x.key === 'row9');
    assert.deepStrictEqual([r9.y, r9.y + r9.h], [250, 300], 'in the box');
    pages.move(-9);
    frame();
    assert.strictEqual(pages.state('l').y, 0);
});

t('reset: the focus to the first target and the lists to the top', () => {
    const pages = new Pages(G), pg = pages.frame(canvas(false), T);
    ['a', 'b'].forEach((k, i) => pg.target(i * 100, 0, 90, 40, k, () => {}));
    pages.done(pg);
    pages.move(1);
    pages.state('l').y = 80;
    pages.reset();
    assert.strictEqual(pages.focused().key, 'a');
    assert.strictEqual(pages.state('l').y, 0);
});

t('press with nothing to press does nothing', () => {
    const pages = new Pages(G);
    assert.strictEqual(pages.press(), undefined);
    assert.strictEqual(pages.move(1), false);
});

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
