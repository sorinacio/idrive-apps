// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
/**
 * fullview.js - the map on the whole cluster (Maps on cluster's "Map on the
 * whole cluster"), page shown or not.
 *
 * With cluster_view 1 in the map settings (patchd's MAP_STATE, which the
 * app's checkbox writes through patchd) and the map on the cluster, this
 * app's layers on cluster-render's panel host the map (PROTOCOL.md "Hosting
 * from layers"): the render draws it at HOST over the panel, the stock
 * gauges under it, faded out along the KOMBI4 dials (the host's mask_mode 1,
 * a cluster-render with host_mask), so the dial rings and the bottom strip
 * show through. The map covers the dials' middle, where the stock speed is,
 * so this draws the speed there itself, in the head unit's BMW font
 * (ttf_glyphs.js), from Vehicle2's statusCarSpeed2.
 *
 * It fails back to BMW's own window: the host lives only while one of this
 * app's layers is drawn over its rect, so the speed's layers are its
 * anchor. Without a fresh speed (none read for STALE_MS), without the BMW
 * font, or on a cluster-render without host_layers, host_mask or text, the
 * layers are hidden and the host ended: the render puts the map back in its
 * own slot and the stock speed shows again. The app stopping or crashing
 * does the same (cluster-render ends a gone client's hosts).
 *
 * Node 8.
 */
'use strict';

const fs = require('fs');
const EventEmitter = require('events');
const { t } = require('./i18n.js');

/* The map's part on the panel: the 1088x480 map's rows 50 to 410, at 1.5
 * times, over the panel's middle (the rect Cockpit+ fitted to the KOMBI4's
 * dials). The mask fades it out along the dials, the top and the bottom
 * strip. */
const HOST = { target: 'map', x: 144, y: 76, w: 1632, h: 540, src_x: 0, src_y: 50, src_w: 1088, src_h: 360,
    mask_mode: 1, mask_feather: 52 };
/* The speed over the left dial's middle, where the stock one is, and its unit
 * under it: panel pixels. */
const SPEED = { x: 300, y: 300, w: 300, h: 108 };
const UNIT = { x: 300, y: 410, w: 300, h: 40 };
const SPEED_PX = 84;          /* the digits' em; each font made at the size it is drawn */
const UNIT_PX = 34;           /* the unit's */
const SHADOW = { dx: 2, dy: 3, r: 2, alpha: 0.9 };
const DIGITS = '0123456789-';
const UNIT_TEXT = 'km/h';
const STATE_FILE = '/var/opt/waze-on-cluster/map.state.conf';
/* patchd's copy of the BMW font: an app cannot read BMW's own (ttf_glyphs.js
 * BMW_FONT), tried after it. */
const FONT_COPY = '/dev/shm/waze-on-cluster/BMWTARG.ttf';
const FONT_RETRY_MS = 10000;  /* the font tried again this often while it cannot be read (patchd may copy it later) */
const POLL_MS = 500;          /* the speed read this often, and on every change */
const STALE_MS = 2000;        /* no speed for this long: back to BMW's window */
const SETTINGS_MS = 1000;     /* the map settings read this often */
const RETRY_MS = 30000;       /* Vehicle2 asked again this often while it cannot be had */
const VEHICLE2 = ['de.bmw.infotainment.vehicle.Vehicle2', '1'];
const SPEED_SCALE = 0.015625; /* km/h a step of speedVehicleCentreOfGravity */
const SPEED_INVALID = 25601;  /* raw values from here (655.36 km/h; 65535: unknown) are no speed */
/* Why the map is not on the whole cluster, by code: the log's words. */
const WHY = {
    off: 'off',
    render: 'cluster-render not connected',
    old: 'this cluster-render cannot host the map with a mask and text',
    speed: 'no speed',
    font: 'no BMW font'
};

/* The speed shown, in km/h: as the stock speedometer reads, a little over
 * the true speed (+2.5 % and 1.5 km/h, Cockpit+'s "OEM" curve), 0 under
 * 0.8 km/h. */
function shownKmh(kmh) {
    return kmh < 0.8 ? 0 : Math.max(0, Math.round(kmh * 1.025 + 1.5));
}

/* km/h from a statusCarSpeed2 value, or null when it holds none. */
function speedOf(v) {
    if (!v || typeof v !== 'object') return null;
    const raw = 'speedVehicleCentreOfGravity' in v ? v.speedVehicleCentreOfGravity : v.speedVehicleCentreofGravity;
    return typeof raw === 'number' && raw >= 0 && raw < SPEED_INVALID ? raw * SPEED_SCALE : null;
}

/* The line under the box while it is ticked, from status(): the map on
 * the whole cluster, or why it is still in BMW's window; '' while it is not
 * wanted (the map off on the cluster). A host cluster-render keeps waiting
 * says why in its own words (PROTOCOL.md, the hosting event). */
function statusText(s) {
    if (!s || !s.want) return '';
    switch (s.code) {
    case 'render': return t('Waiting for Cluster renderer');
    case 'old': return t('Update Cluster renderer');
    case 'speed': return t('No speed from the car');
    case 'font': return t("BMW font can't be read") + (s.fontError ? ` (${s.fontError})` : '');
    default: break;
    }
    if (s.hosting && s.hosting.state === 'live') return t('On the whole cluster');
    return t('Waiting: {0}', (s.hosting && s.hosting.reason) || '\u2014');
}

/* A key = value file's whole numbers. */
function readSettings(text) {
    const s = {};
    String(text || '').split('\n').forEach((l) => {
        const m = /^\s*(\w+)\s*=\s*(-?\d+)\s*$/.exec(l);
        if (m) s[m[1]] = Number(m[2]);
    });
    return s;
}

/* A glyph dilated by r pixels (a disc), for the shadow under the digits. */
function dilate(g, r) {
    if (!g.w || !g.h) return Object.assign({}, g);
    const w = g.w + 2 * r, h = g.h + 2 * r, out = Buffer.alloc(w * h);
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            let m = 0;
            for (let dy = -r; dy <= r; dy++)
                for (let dx = -r; dx <= r; dx++) {
                    if (dx * dx + dy * dy > r * r + 1) continue;
                    const sx = x - r + dx, sy = y - r + dy;
                    if (sx >= 0 && sy >= 0 && sx < g.w && sy < g.h) m = Math.max(m, g.pixels[sy * g.w + sx]);
                }
            out[y * w + x] = m;
        }
    return { w, h, left: g.left - r, top: g.top - r, advance: g.advance, pixels: out };
}

/* chars' glyphs and their shadow's as Font.fromGlyphs takes them (top from
 * the line's top), in a line just high enough, or null when the font lacks
 * one. */
function speedGlyphs(font, ttf, px, chars) {
    const gs = [];
    for (const ch of Array.from(new Set(Array.from(chars)))) {
        const g = ttf.glyph(font, ch, px);
        if (!g) return null;
        gs.push(Object.assign({ char: ch }, g));
    }
    const above = Math.max.apply(null, gs.map((g) => (g.w ? -g.top : 0))) + SHADOW.r + 1;
    const below = Math.max.apply(null, gs.map((g) => (g.w ? g.top + g.h : 0))) + SHADOW.r + 1;
    const line = above + below;
    const at = (g) => Object.assign({}, g, { top: above + g.top });
    return { line, glyphs: gs.map(at), shadow: gs.map((g) => Object.assign(at(dilate(g, SHADOW.r)), { char: g.char })) };
}

class FullView extends EventEmitter {
    /* opts: log; someipBuilders (oap-sdk's, for Vehicle2); and for tests:
     * ClusterRender, text ({ Font, Text }), ttf (ttf_glyphs.js), stateFile,
     * readFile, now, setInterval/clearInterval. */
    constructor(opts) {
        super();
        this.log = opts.log;
        this.someip = opts.someipBuilders;
        this.ClusterRender = opts.ClusterRender || require('./cluster_render_client.js').ClusterRender;
        this.text = opts.text || require('./cluster_render_text.js');
        this.ttf = opts.ttf || require('./ttf_glyphs.js');
        this.stateFile = opts.stateFile || STATE_FILE;
        this.readFile = opts.readFile || ((f) => fs.readFileSync(f, 'utf8'));
        this.now = opts.now || Date.now;
        this.setInterval = opts.setInterval || setInterval;
        this.clearInterval = opts.clearInterval || clearInterval;
        this.view = null;         /* cluster_view as saved (null: not read yet) */
        this.want = false;        /* cluster_view 1 with the map on the cluster */
        this.kmh = null;          /* the last speed read; null: none */
        this.speedAt = -Infinity; /* when it was read */
        this.cr = null;
        this.layers = null;       /* { speed, speedShadow, unit, unitShadow } once made */
        this.shown = false;       /* the layers shown and the map hosted */
        this.why = 'off';         /* why not shown, for the log */
        this.code = 'off';        /* the same, as WHY's key; '' while shown */
        this.hosting = null;      /* the map's host as cluster-render tells it ({ state, reason }); null: not told */
        this.timers = [];
        this.proxy = null;
        this.retryAt = 0;
        this.fontPaths = opts.fontPaths || [FONT_COPY, this.ttf.BMW_FONT];
        this.fontError = '';      /* why the font could not be read, each path's reason; '' once read */
        this.fontTryAt = 0;       /* not tried again before this */
        this.whyKey = 'off';      /* why and the font's reason, as last told */
    }

    start() {
        this._readSettings();
        /* they keep no process alive (the app's own work does) */
        const every = (fn, ms) => { const tm = this.setInterval(fn, ms); if (tm && tm.unref) tm.unref(); this.timers.push(tm); };
        every(() => this._readSettings(), SETTINGS_MS);
        every(() => this._poll(), POLL_MS);
    }

    stop() {
        this.timers.forEach((t) => this.clearInterval(t));
        this.timers = [];
        this._disconnect();
    }

    /* The saved setting: true, false, or null before it was read. */
    setting() {
        return this.view;
    }

    status() {
        return { want: this.want, shown: this.shown, why: this.why, code: this.code, kmh: this.kmh, hosting: this.hosting,
            fontError: this.fontError };
    }

    _readSettings() {
        let s;
        try { s = readSettings(this.readFile(this.stateFile)); } catch (e) { s = {}; }
        const view = s.cluster_view === 1;
        if (view !== this.view) {
            this.view = view;
            this.emit('change');
        }
        const want = view && s.cluster !== 0;
        if (want === this.want) return;
        this.want = want;
        this.log.info(`full view: ${want ? 'on' : 'off'}`);
        if (want) {
            this._connect();
            this._startSpeed();
        } else {
            this._disconnect();
        }
        this._update();
    }

    /* Vehicle2's speed: subscribed, and read every POLL_MS, so a car at a
     * standstill (no change to tell) still counts as read. */
    _startSpeed() {
        if (this.proxy || !this.someip) return;
        const [iface, instance] = VEHICLE2;
        this.proxy = { pending: true };
        Promise.resolve()
            .then(() => this.someip.buildTypedProxy(iface, instance))
            .then((p) => p.init().then(() => p.waitUntilAvailable()).then(() => p))
            .then((p) => {
                this.proxy = p;
                this.log.info('full view: the speed from Vehicle2 statusCarSpeed2');
                return p.statusCarSpeed2.subscribe((v) => this._speed(v));
            })
            .catch((err) => {
                this.proxy = null;
                this.log.warn(`full view: no speed from ${iface}: ${err && err.message}`);
            });
    }

    _poll() {
        /* Vehicle2 refused or not there yet: asked again every RETRY_MS while wanted */
        if (this.want && !this.proxy && this.now() >= this.retryAt) {
            this.retryAt = this.now() + RETRY_MS;
            this._startSpeed();
        }
        const p = this.proxy;
        if (this.want && p && !p.pending && p.statusCarSpeed2 && !this.polling) {
            this.polling = true;
            Promise.resolve()
                .then(() => p.statusCarSpeed2.getValue())
                .then((v) => this._speed(v), () => {})
                .then(() => { this.polling = false; });
        }
        this._update();
    }

    _speed(v) {
        const kmh = speedOf(v);
        if (kmh === null) {
            if (!this.badSpeed) this.log.warn(`full view: a speed value without speedVehicleCentreOfGravity: ${JSON.stringify(v)}`);
            this.badSpeed = true;
            return;
        }
        this.kmh = kmh;
        this.speedAt = this.now();
        this._update();
    }

    _connect() {
        if (this.cr) return;
        this.cr = new this.ClusterRender('robertn_waze_cluster');
        /* the client makes its fonts, layers and host again after a reconnect, as last set */
        this.cr.on('ready', () => this._update());
        this.cr.on('disconnected', () => this._update());
        this.cr.on('hosting', (target, ev) => {
            if (target !== 'map') return;
            this.log.info(`full view: the map's host ${ev.state}${ev.reason ? ': ' + ev.reason : ''}`);
            this.hosting = { state: ev.state, reason: ev.reason || '' };
            this.emit('change');
        });
        this.cr.on('refused', (op, ref, why) => this.log.warn(`full view: cluster-render refused ${op}: ${why}`));
        this.cr.connect();
    }

    _disconnect() {
        if (!this.cr) return;
        if (this.shown) this.cr.unhost('map');
        this.cr.close();
        this.cr = null;
        this.layers = null;
        this.shown = false;
        this.hosting = null;
    }

    /* The layers, made once a connected service can draw them: the shadow
     * under the digits, the unit under the speed. Hidden until shown. The
     * font from the first of fontPaths that has the glyphs; none: tried
     * again FONT_RETRY_MS later. */
    _makeLayers() {
        if (this.layers) return true;
        if (this.now() < this.fontTryAt) return false;
        let g = null, u = null;
        const errs = [];
        for (const p of this.fontPaths) {
            const o = this.ttf.open(p);
            g = o.font && speedGlyphs(o.font, this.ttf, SPEED_PX, DIGITS);
            u = g && speedGlyphs(o.font, this.ttf, UNIT_PX, UNIT_TEXT);
            if (g && u) {
                this.log.info(`full view: the BMW font from ${p}`);
                break;
            }
            errs.push(o.font ? 'no digits' : o.error);
        }
        if (!g || !u) {
            const why = errs.join(', ');
            if (why !== this.fontError)
                this.log.warn(`full view: the BMW font cannot be read (${this.fontPaths.map((p, i) => p + ': ' + errs[i]).join('; ')}): the map stays in BMW's window`);
            this.fontError = why;
            this.fontTryAt = this.now() + FONT_RETRY_MS;
            return false;
        }
        this.fontError = '';
        const { Font, Text } = this.text;
        const fonts = (gl) => {
            const f = Font.fromGlyphs(gl.line, gl.glyphs), s = Font.fromGlyphs(gl.line, gl.shadow);
            return { f: f, ref: f.asset(this.cr, 'panel'), s: s, sref: s.asset(this.cr, 'panel'), line: gl.line };
        };
        const d = fonts(g), un = fonts(u);
        /* a line as high as the font's, so each atlas pixel is a pixel; in the middle of its box */
        const layer = (font, ref, r, line, z, color, dx, dy) => new Text(this.cr, font, ref, { target: 'panel',
            klass: 'overlay', z: z, x: r.x + (dx || 0), y: r.y + Math.round((r.h - line) / 2) + (dy || 0), w: r.w, h: line,
            align: 'right', maxGlyphs: 8, color: color, visible: false });
        const black = [0, 0, 0, SHADOW.alpha], white = [1, 1, 1, 1];
        this.layers = {
            speedShadow: layer(d.s, d.sref, SPEED, d.line, 12, black, SHADOW.dx, SHADOW.dy),
            speed: layer(d.f, d.ref, SPEED, d.line, 13, white),
            unitShadow: layer(un.s, un.sref, UNIT, un.line, 12, black, 1, 2),
            unit: layer(un.f, un.ref, UNIT, un.line, 13, white),
        };
        this.layers.unitShadow.set(UNIT_TEXT);
        this.layers.unit.set(UNIT_TEXT);
        return true;
    }

    /* Shown when wanted, connected to a service that draws it, with the BMW
     * font and a fresh speed; else the layers hidden and the host ended. */
    _update() {
        const cr = this.cr;
        let code = '';
        if (!this.want) code = 'off';
        else if (!cr || !cr.ready) code = 'render';
        else if (!cr.hostLayers || !cr.hostMask || !cr.texts) code = 'old';
        else if (this.kmh === null || this.now() - this.speedAt > STALE_MS) code = 'speed';
        else if (!this._makeLayers()) code = 'font';
        const why = code ? WHY[code] : '';
        const show = !code;
        if (show) {
            const s = String(shownKmh(this.kmh));
            this.layers.speed.set(s);
            this.layers.speedShadow.set(s);
        }
        /* The client keeps what is set (and sends it once connected): hidden
         * and unhosted also while it is not connected, so a reconnect brings
         * back only what is still wanted. */
        if (show !== this.shown) {
            if (cr) {
                if (this.layers)
                    Object.keys(this.layers).forEach((k) => { if (this.layers[k].ref) cr.set(this.layers[k].ref, { visible: show }); });
                if (show) cr.host('panel', HOST);
                else cr.unhost('map');
            }
            this.hosting = null;   /* a new host is told again from the start */
            this.shown = show;
            this.log.info(`full view: ${show ? 'the map on the whole cluster' : 'the map in BMW\'s window (' + why + ')'}`);
        }
        const key = why + (code === 'font' ? ': ' + this.fontError : '');
        const changed = key !== this.whyKey;
        this.whyKey = key;
        this.why = why;
        this.code = code;
        if (changed) this.emit('change');
    }
}

module.exports = { FullView, HOST, SPEED, UNIT, WHY, FONT_COPY, FONT_RETRY_MS, shownKmh, speedOf, readSettings, speedGlyphs, dilate, statusText, STALE_MS };
