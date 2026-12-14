// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * views.js - App startup's page, drawn from the model's view (model.js) on a page.js frame.
 *
 *   draw(pg, t, v, act)   act: { tab(i), toggle(id), confirmOff(), cancel(), pick(mb), memory(keep), memoryDefault() }
 *
 * The kit's page is 1600 x 520: the tabs over y 36 (in the HMI's title strip where the kit runs the screen), four
 * tiles from G.TOP, then one panel down to the page's bottom (G.pageBottom: lower where the kit's bar is slim).
 * Node 8.
 */
const G = require('./kit/gauges');

const TABS = ['Apps', 'Memory'];
const GREEN = '#35c46a';
const X0 = 24, W = 1552, TILE_Y = 44, TILE_H = 115, PANEL_Y = 176;

function fit(cv, s, size, w, opt) {
    s = String(s);
    if (cv.textWidth(s, size, opt) <= w) return s;
    let n = s.length;
    while (n > 1 && cv.textWidth(s.slice(0, n) + '…', size, opt) > w) n--;
    return s.slice(0, n) + '…';
}
/** Tile i of four: its label, a big value, a note at its right; fill (0..1): a thin bar under the value. */
function tile(pg, t, i, label, value, sub, color, fill) {
    const cv = pg.cv, w = (W - 3 * 16) / 4, x = X0 + i * (w + 16);
    G.panel(cv, t, x, TILE_Y, w, TILE_H, label);
    cv.text(String(value), x + 18, 140, 60, color || t.text, { font: 'num' });
    if (sub) cv.text(fit(cv, sub, 22, w - 150), x + w - 18, 140, 22, t.dim, { align: 'right' });
    if (fill != null) {
        cv.roundRect(x + 18, 149, w - 36, 5, 2.5, t.track);
        cv.roundRect(x + 18, 149, Math.max(5, (w - 36) * Math.min(1, fill)), 5, 2.5, fill > 0.9 ? t.warn : t.accent);
    }
}
/** The panel under the tiles, with the service's answer at its top right. */
function panel(pg, t, title, line) {
    const cv = pg.cv;
    const p = G.panel(cv, t, X0, PANEL_Y, W, G.pageBottom(cv) - PANEL_Y, title);
    if (line) {
        const c = line.kind === 'fail' ? t.crit : line.kind === 'ok' ? GREEN : t.dim;
        cv.text(fit(cv, line.text, 22, 1000), X0 + W - 18, PANEL_Y + 36, 22, c, { align: 'right' });
    }
    return p;
}
function pill(cv, t, x, y, w, h, text, color) {
    cv.roundRect(x, y, w, h, 6, G.withAlpha(color, 0.22));
    cv.text(text, x + w / 2, y + h / 2 + 7, 19, color, { align: 'center', font: 'bold', spacing: 0.3 });
}

function backgroundCard(pg, t, v, act) {
    const cv = pg.cv, p = panel(pg, t, 'Switch off ' + v.card.id + '?', v.line);
    cv.text('It starts by itself now. Switched off, what it does in the background stops until you open it.', p.x + 24, p.y + 104, 26, t.text);
    cv.text('This applies at the next start of the iDrive.', p.x + 24, p.y + 144, 24, t.dim);
    const x = p.x + 24 + pg.button(p.x + 24, p.y + 186, 0, 50, 'Cancel', () => act.cancel(), { key: 'card:cancel' }) + 16;
    pg.button(x, p.y + 186, 0, 50, 'Switch off', () => act.confirmOff(), { key: 'card:off', color: t.crit, primary: true, busy: v.busy });
}

function appsTab(pg, t, v, act) {
    const cv = pg.cv, m = v.memory;
    tile(pg, t, 0, 'Autostart', v.autostart, v.autostart === 1 ? 'app by itself' : 'apps by themselves');
    tile(pg, t, 1, 'Apps memory', m ? m.usageMb : '--', m ? 'of ' + m.limitMb + ' MB' : '',
        m && m.usageMb / m.limitMb > 0.9 ? t.warn : t.text, m ? m.usageMb / m.limitMb : null);
    tile(pg, t, 2, 'Swap', m ? m.swapMb : '--', 'MB of apps');
    tile(pg, t, 3, 'Next start', v.changes, v.changes ? (v.changes === 1 ? 'app changes' : 'apps change') : 'nothing changes',
        v.changes ? t.warn : t.text);
    if (v.card) return backgroundCard(pg, t, v, act);
    const p = panel(pg, t, 'Store apps', v.line);
    if (v.error) {
        cv.text(fit(cv, v.error, 26, W - 80), X0 + W / 2, p.y + 150, 26, t.crit, { align: 'center' });
        return;
    }
    const box = { x: X0 + 12, y: p.y + 58, w: W - 24, h: p.h - 70 };
    pg.list('apps', box, 52, v.apps, (a, i, y) => {
        const mid = y + 26, mem = a.rssMb + a.swapMb;
        if (i) cv.fillRect(box.x + 8, y, box.w - 32, 1, G.withAlpha('#ffffff', 0.08));
        cv.text(fit(cv, a.id, 28, 560), box.x + 12, mid + 10, 28, a.lum ? t.dim : t.text);
        cv.text(fit(cv, a.version, 22, 140), box.x + 600, mid + 8, 22, t.dim);
        // its memory: RAM, then swap, on a scale of 200 MB (or its own, when more)
        const bx = box.x + 760, bw = 240, scale = Math.max(200, mem);
        cv.roundRect(bx, mid - 4, bw, 8, 4, t.track);
        if (a.rssMb) cv.roundRect(bx, mid - 4, Math.max(8, bw * a.rssMb / scale), 8, 4, t.accent);
        if (a.swapMb) cv.roundRect(bx + bw * a.rssMb / scale, mid - 4, Math.max(8, bw * a.swapMb / scale), 8, 4, G.withAlpha(t.warn, 0.8));
        cv.text(mem ? mem + ' MB' : a.running ? '0 MB' : 'not running', bx + bw + 16, mid + 8, 22, mem ? t.text : t.dim);
        if (a.pill) pill(cv, t, box.x + 1150, mid - 17, 250, 34, a.pill, a.lum ? t.dim : t.warn);
        if (!a.lum) pg.toggle(box.x + box.w - 120, mid - 19, a.on, () => act.toggle(a.id), { key: 'app:' + a.id, busy: v.busy });
    });
}

function memoryTab(pg, t, v, act) {
    const cv = pg.cv, m = v.memory;
    if (!m) {
        const p = panel(pg, t, 'Memory for apps', v.line);
        cv.text('The apps\' memory group can not be read.', X0 + W / 2, p.y + 150, 26, t.dim, { align: 'center' });
        return;
    }
    tile(pg, t, 0, 'Limit', m.limitMb, 'MB');
    tile(pg, t, 1, 'Peak', m.maxMb, 'MB at most', m.maxMb >= m.limitMb ? t.warn : t.text);
    tile(pg, t, 2, 'Full', m.failcnt, 'times', m.failcnt ? t.warn : t.text);
    tile(pg, t, 3, 'Free', m.availMb, 'MB on the unit');
    const p = panel(pg, t, 'Memory for apps', v.line);
    const kept = m.savedMb ? 'Kept at every start: ' + m.savedMb + ' MB.' : m.limitMb === m.bmwMb ? 'The BMW default.' : 'Until the next start.';
    const bx = p.x + 24, bw = p.w - 48, by = p.y + 84, top = Math.max(1500, m.limitMb, m.maxMb);
    const X = (mb) => bx + bw * Math.min(1, mb / top);
    cv.text('Used ' + m.usageMb + ' MB of ' + m.limitMb + ' MB, ' + m.swapMb + ' MB in swap. ' + kept, bx, p.y + 70, 22, t.dim);
    cv.roundRect(bx, by, bw, 22, 4, t.track);
    cv.roundRect(bx, by, Math.max(6, X(m.usageMb) - bx), 22, 4, m.usageMb / m.limitMb > 0.9 ? t.warn : t.accent);
    cv.fillRect(X(m.maxMb) - 1, by - 3, 2, 28, t.crit);                // the peak
    cv.fillRect(X(m.limitMb) - 1.5, by - 7, 3, 36, t.text);            // the limit
    cv.text(m.limitMb === m.bmwMb ? 'limit, BMW default' : 'limit', X(m.limitMb), by + 50, 18, t.text, { align: 'center' });
    if (m.limitMb !== m.bmwMb) {                                        // the BMW default, under the bar
        cv.fillRect(X(m.bmwMb) - 1, by + 22, 2, 10, t.dim);
        cv.text('BMW default', X(m.bmwMb), by + 50, 18, t.dim, { align: 'center' });
    }
    cv.text('0', bx, by + 50, 18, t.dim);
    cv.text(top + ' MB', bx + bw, by + 50, 18, t.dim, { align: 'right' });
    // the choices: the picked one lit; a refused one grey (pressed, it says why)
    const cy = by + 68;
    let x = bx;
    m.choices.forEach((c) => {
        x += pg.button(x, cy, 170, 46, c.mb + ' MB', () => act.pick(c.mb), { key: 'mb:' + c.mb, primary: c.mb === m.chosen,
            color: c.why ? t.dim : null }) + 12;
    });
    const note = m.why ? m.chosen + ' MB: ' + m.why : m.chosen === m.limitMb ? 'This is the limit now.' : m.chosen + ' MB: for now, or at every start.';
    cv.text(fit(cv, note, 22, bw), bx, cy + 76, 22, m.why ? t.warn : t.dim);
    const off = v.busy || !!m.why, ay = cy + 92;
    let ax = bx;
    ax += pg.button(ax, ay, 0, 46, 'For now', () => act.memory(false), { key: 'mem:now', busy: off }) + 12;
    ax += pg.button(ax, ay, 0, 46, 'At every start', () => act.memory(true), { key: 'mem:keep', primary: true, busy: off }) + 12;
    pg.button(ax, ay, 0, 46, 'BMW default', () => act.memoryDefault(), { key: 'mem:bmw', busy: v.busy });
}

function draw(pg, t, v, act) {
    const cv = pg.cv, sel = v.tab === 'memory' ? 1 : 0;
    if (!v.service) {
        const p = G.panel(cv, t, X0, TILE_Y, W, G.pageBottom(cv) - TILE_Y, 'App startup');
        cv.text(v.stale ? 'The App startup service stopped answering:' : 'The App startup service is not running:',
            X0 + W / 2, p.y + 190, 30, t.text, { align: 'center' });
        cv.text(v.stale ? 'restart the head unit.' : 'install App startup from the Store, then restart the head unit.',
            X0 + W / 2, p.y + 236, 26, t.dim, { align: 'center' });
    } else if (sel === 1) memoryTab(pg, t, v, act);
    else appsTab(pg, t, v, act);
    G.frame(cv, t, TABS, sel, []);
}

module.exports = { draw, TABS };
