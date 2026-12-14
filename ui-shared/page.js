// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * page.js - what can be pressed on a kit app's page, the same where the kit runs the screen (cv.own: the GPU
 * renderer with touch, full-screen layout) and elsewhere (the software path, a renderer without touch).
 *
 *   const pages = new Pages(G);                  once (G: kit/gauges): the focus and the lists' scroll
 *   const pg = pages.frame(cv, t);               each frame, on the Recorder from ctx.canvas()
 *   pg.button(x, y, w, h, label, run, o)         o: { key, primary, color, busy }; w 0: as wide as its label;
 *                                                returns its width
 *   pg.toggle(x, y, on, run, o)                  a switch, 76 x 38; o: { key, busy }
 *   pg.target(x, y, w, h, key, run)              anything else pressable (a row)
 *   pg.list(key, box, rowH, rows, drawRow)       rows in box { x, y, w, h }, scrolled; drawRow(row, i, y)
 *   pages.done(pg)                               after the page: elsewhere, the focus frame
 *   pages.move(d), pages.press()                 elsewhere: the HMI bar's Previous / Next, and Select
 *   pages.scroll(dy)                             where the kit runs the screen (ctx.onScroll): true when it moved
 *   pages.reset()                                another page: the focus on its first target, the lists at the top
 *
 * Where the kit runs the screen every target is the kit's (cv.target), so touch and the controller are its own,
 * and a list that scrolls tells the kit where it is (cv.scroll). Elsewhere the targets make a ring in the order
 * they are drawn, a frame shows the one Select presses, and a list keeps that one in view. Node 8.
 */
const BTN_FILL = '#ffffff17', BTN_EDGE = '#ffffff33';
const MIN_H = 20;      // a row cut by its list's edge stays pressable while this much of it shows
const LABEL = { align: 'center', font: 'bold', spacing: 0.3 };

class Frame {
    constructor(pages, cv, t) {
        this.pages = pages;
        this.G = pages.G;
        this.cv = cv;
        this.t = t;
        this.own = !!cv.own;
        this.ring = [];
        this.lists = [];
        this.within = null;     // the list row being drawn: { key, box, row }
    }
    target(x, y, w, h, key, run) {
        if (!run) return;
        key = String(key);
        const L = this.within;
        if (this.own) {
            if (L) {
                const top = Math.max(y, L.box.y), bottom = Math.min(y + h, L.box.y + L.box.h);
                if (bottom - top < MIN_H) return;
                y = top;
                h = bottom - top;
            }
            this.cv.target(x, y, w, h, run, key, 6);
            return;
        }
        this.ring.push({ x, y, w, h, key, run, box: L ? L.box : null, list: L ? L.key : null, row: L ? L.row : -1 });
    }
    button(x, y, w, h, label, run, o) {
        o = o || {};
        const G = this.G, cv = this.cv, t = this.t, busy = !!o.busy || !run, key = o.key || label;
        if (this.own) return G.button(cv, t, x, y, w, h, label, run, { key, primary: o.primary, color: o.color, busy });
        const text = String(label).toUpperCase(), size = h * 0.42;
        if (!w) w = Math.max(h * 2.4, cv.textWidth(text, size, LABEL) + h * 0.9);
        const c = o.color || t.sel || t.accent;
        if (o.primary) {
            cv.roundRect(x, y, w, h, 6, G.withAlpha(c, busy ? 0.2 : 0.55));
            cv.strokeRoundRect(x, y, w, h, 6, 1, G.withAlpha(c, busy ? 0.4 : 0.9));
        } else {
            cv.roundRect(x, y, w, h, 6, BTN_FILL);
            cv.strokeRoundRect(x, y, w, h, 6, 1, o.color ? G.withAlpha(o.color, busy ? 0.3 : 0.8) : busy ? '#ffffff1a' : BTN_EDGE);
        }
        const fg = busy ? G.withAlpha(t.dim, 0.7) : o.primary ? t.text : o.color || t.text;
        cv.text(text, x + w / 2, y + h / 2 + size * 0.36, size, fg, LABEL);
        if (!busy) this.target(x, y, w, h, key, run);
        return w;
    }
    toggle(x, y, on, run, o) {
        o = o || {};
        const G = this.G, cv = this.cv, t = this.t, S = t.sel || t.accent, w = 76, h = 38, a = o.busy ? 0.45 : 1;
        cv.roundRect(x, y, w, h, h / 2, on ? G.withAlpha(S, a) : G.withAlpha('#ffffff', 0.16 * a));
        cv.circle(on ? x + w - h / 2 : x + h / 2, y + h / 2, h / 2 - 5, G.withAlpha('#ffffff', a));
        if (!o.busy) this.target(x - 8, y - 6, w + 16, h + 12, o.key || 'toggle', run);
        return w;
    }
    list(key, box, rowH, rows, drawRow) {
        const cv = this.cv, st = this.pages.state(key), total = rows.length * rowH;
        st.max = Math.max(0, total - box.h);
        if (!this.own) {        // elsewhere the focus decides: its row in view
            const f = this.pages.focused();
            if (f && f.list === key && f.row >= 0) {
                const top = f.row * rowH;
                if (top < st.y) st.y = top;
                if (top + rowH > st.y + box.h) st.y = top + rowH - box.h;
            }
        }
        st.y = Math.min(Math.max(0, st.y), st.max);
        cv.clip(box.x, box.y, box.w, box.h);
        rows.forEach((row, i) => {
            const ry = box.y + i * rowH - st.y;
            // where the kit runs the screen, the rows in view; elsewhere every row (the ring has them all)
            if (this.own && (ry + rowH <= box.y || ry >= box.y + box.h)) return;
            this.within = { key, box, row: i };
            drawRow(row, i, ry);
            this.within = null;
        });
        cv.noclip();
        if (st.max) {
            const bh = Math.max(40, box.h * box.h / total);
            const bar = { x: box.x + box.w - 8, y: box.y + (box.h - bh) * st.y / st.max, w: 6, h: bh };
            cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, this.G.withAlpha(this.t.text, 0.3));
            if (this.own) cv.scroll = { y: box.y, bar };
        }
        this.lists.push({ key, st });
        return total;
    }
}

class Pages {
    constructor(G) {
        this.G = G;
        this.states = {};
        this.focus = 0;
        this.focusKey = null;
        this.last = null;
    }
    state(key) { return this.states[key] || (this.states[key] = { y: 0, max: 0 }); }
    frame(cv, t) { return new Frame(this, cv, t); }
    /** The target the focus is on, in the last frame drawn elsewhere (null where the kit runs the screen). */
    focused() {
        const ring = this.last && !this.last.own ? this.last.ring : [];
        if (!ring.length) return null;
        return ring.find((r) => r.key === this.focusKey) || ring[Math.min(this.focus, ring.length - 1)];
    }
    done(pg) {
        this.last = pg;
        if (pg.own || !pg.ring.length) return;
        let i = this.focusKey === null ? -1 : pg.ring.findIndex((r) => r.key === this.focusKey);
        if (i < 0) i = Math.min(this.focus, pg.ring.length - 1);
        this.focus = i;
        this.focusKey = pg.ring[i].key;
        const r = pg.ring[i], b = r.box;
        if (b && (r.y < b.y - 1 || r.y + r.h > b.y + b.h + 1)) return;     // out of its list's view: the next frame scrolls
        pg.cv.strokeRoundRect(r.x - 4, r.y - 4, r.w + 8, r.h + 8, 8, 3, pg.t.sel || pg.t.accent);
    }
    move(d) {
        const ring = this.last && !this.last.own ? this.last.ring : [];
        if (!ring.length) return false;
        this.focus = ((this.focus + d) % ring.length + ring.length) % ring.length;
        this.focusKey = ring[this.focus].key;
        return true;
    }
    press() {
        const r = this.focused();
        return r ? r.run() : undefined;
    }
    scroll(dy) {
        const l = this.last ? this.last.lists.filter((x) => x.st.max > 0).pop() : null;
        if (!l) return false;
        const y = Math.min(Math.max(0, l.st.y + dy), l.st.max), moved = y !== l.st.y;
        l.st.y = y;
        return moved;
    }
    reset() {
        this.focus = 0;
        this.focusKey = null;
        this.states = {};
    }
}

module.exports = { Pages };
