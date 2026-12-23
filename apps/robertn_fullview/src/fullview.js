// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
/**
 * fullview.js - the CarPlay or Android Auto map on the whole cluster, page
 * shown or not.
 *
 * Maps on cluster's waze-on-cluster draws the phone's map in BMW's map
 * window (cluster-render's map target, 1088x480). While this app's setting
 * is on, this app's layers on cluster-render's panel host that map
 * (PROTOCOL.md "Hosting from layers"): the render draws it at HOST over the
 * panel, just under the app's text layers there (the host's anchor), and
 * fades it out along the KOMBI4 dials as it draws it (the host's mask_mode
 * 1 and mask_feather, mask.js FEATHER), so BMW's dial rings and bottom strip
 * stay on the cluster. The KOMBI draws BMW's gauges and then the panel into
 * one picture: only a map drawn transparent there leaves them, a layer drawn
 * over the map cannot bring them back. The map covers the dials' middle,
 * where the stock speed is, so this draws the speed there itself, in the
 * head unit's BMW font (ttf_glyphs.js), from Vehicle2's statusCarSpeed2,
 * and with a BcWidget (bc_widget.js) the on-board computer's pages on the
 * right, where the KOMBI takes BMW's own widget away while the map is on
 * the whole cluster, turned with the BC button.
 *
 * On the whole cluster only while: the setting is on (the app's own, kept
 * in its data folder; on until turned off); Maps on cluster has the map on
 * the cluster (cluster not 0 in waze-on-cluster's map settings, STATE_FILE);
 * cluster-render is connected with host_layers, host_mask, host_layout and
 * text, and has
 * not refused the host; waze-on-cluster shows the phone's map (its status,
 * WAZE_STATUS: state showing or starting, and not BMW's own route guiding);
 * a speed was read in the last STALE_MS; and the BMW font can be read. Else
 * every layer is hidden and the host ended: the render puts the map back in
 * BMW's window and the stock speed shows again, and the page says why
 * (WHY). The app stopping or crashing does the same (cluster-render ends a
 * gone client's hosts). The host goes once the layers are shown and ends
 * before they hide, always with its mask, and only to a service whose hello
 * has host_mask (one that cannot draw the mask refuses it), so the map is
 * never on the panel unmasked.
 *
 * The map is drawn for that rect: the app declares a map layout of its own
 * (package/cluster-map-layouts.json, LAYOUT: 1632x540, its safe area the part
 * the driver sees whole and clear of the readouts, mask.js safeRect), and the
 * host names it (waze-on-cluster README.md "Map layouts", from 0.18.0), so the
 * phone draws its map at that size, not BMW's 1088x480 scaled up. The host
 * gives Maps on cluster's turn card a place at the top of the map and at its
 * bottom (cluster-render PROTOCOL.md "The host's turn card"). Turning the
 * setting off or on changes nothing of the phone's session: the layout stays
 * declared while the app is installed, and the map goes back to BMW's window
 * (woc/map) once the host ends.
 *
 * Ported from the fork's Maps on cluster (feat/map-whole-cluster, 8255bb1),
 * with the same masked host (cluster-render 0.11.90 of the fork).
 *
 * Node 8.
 */
'use strict';

const fs = require('fs');
const EventEmitter = require('events');
const i18n = require('./i18n.js');
const { t } = i18n;
const mask = require('./mask.js');
const { DATA_DIR, writeKept } = require('./data_dir.js');

const APP = 'robertn_fullview';
/* The app's map layout (package/cluster-map-layouts.json): the map made at
 * the size of its place on the panel. */
const LAYOUT = { name: 'whole', w: 1632, h: 540 };
/* Where the host gives Maps on cluster's turn card a place, in panel pixels:
 * centred, its top edge at card_top, its bottom edge at card_bottom, at most
 * card_w wide, inside the part of the map the mask leaves whole. */
const CARD = { card_x: 960, card_top: 140, card_w: 520, card_bottom: 556 };
/* The map's place on the panel: the panel's middle (the rect Cockpit+ fitted
 * to the KOMBI4's dials), the map drawn there at LAYOUT's size, faded out by
 * cluster-render along the dials, the top and the bottom strip (mask_mode 1,
 * the curve mask.js maskAlpha() follows). */
const HOST = Object.assign({ target: 'map', x: 144, y: 76, w: LAYOUT.w, h: LAYOUT.h, layout: `${APP}/${LAYOUT.name}`,
    mask_mode: 1, mask_feather: mask.FEATHER }, CARD);
/* The speed over the left dial's middle, where the stock one is, and its unit
 * under it: panel pixels. */
const SPEED = { x: 300, y: 300, w: 300, h: 108 };
const UNIT = { x: 300, y: 410, w: 300, h: 40 };
const SPEED_PX = 84;          /* the digits' em; each font made at the size it is drawn */
const UNIT_PX = 34;           /* the unit's */
const SHADOW = { dx: 2, dy: 3, r: 2, alpha: 0.9 };
/* The on-board computer's pages over the right dial's middle, where BMW's
 * widget is, mirroring the speed: a title, then three rows of a label over
 * its value, left-aligned. Panel pixels; the rows' tops. */
const WIDGET = { x: 1330, w: 330, title: 214, label: 256, value: 282, row: 80 };
const WIDGET_LABEL_PX = 24;   /* the title's and the labels' em */
const WIDGET_VALUE_PX = 32;   /* the values' */
const WIDGET_GLYPHS = 32;     /* the most glyphs a widget line holds */
const MAX_FONT_GLYPHS = 1024; /* a font's glyphs at most (cluster-render's PROTOCOL.md "Text") */
const WIDGET_TITLE_RGBA = [0.71, 0.74, 0.78, 1];
const WIDGET_LABEL_RGBA = [0.5, 0.72, 0.94, 1];
/* What this app draws over the map (with the shadows): the safe area keeps
 * clear of it. */
const KEEP_OUT = [
    { x: SPEED.x, y: SPEED.y, w: SPEED.w + SHADOW.dx, h: SPEED.h + SHADOW.dy },
    { x: UNIT.x, y: UNIT.y, w: UNIT.w + 1, h: UNIT.h + 2 },
    { x: WIDGET.x, y: WIDGET.title, w: WIDGET.w + 1, h: WIDGET.value + 2 * WIDGET.row + 2 * WIDGET_VALUE_PX - WIDGET.title }
];
const DIGITS = '0123456789-';
const UNIT_TEXT = 'km/h';
/* The app's setting: {"on": true|false}; none (or one that does not read): on. */
const SETTING_FILE = `${DATA_DIR}/fullview.json`;
/* Maps on cluster's map settings (patchd writes them, 0644): cluster 0 is
 * the map off on the cluster. */
const STATE_FILE = '/var/opt/waze-on-cluster/map.state.conf';
/* waze-on-cluster's status line (native/waze-on-cluster/src/main.cpp
 * status_line), written beside its FIFO at most once a second when it
 * changes, 0644, for readers that do not take its control socket (which
 * has one owner: Maps on cluster's page); gone while the render is not
 * running. */
const WAZE_STATUS = '/run/waze-on-cluster/status.json';
/* The BMW font: the fullview tool's copy (root, 0644), patchd's copy, then
 * BMW's own (ttf_glyphs.js BMW_FONT), which an app cannot read. */
const FONT_COPIES = ['/dev/shm/fullview/BMWTARG.ttf', '/dev/shm/waze-on-cluster/BMWTARG.ttf'];
const FONT_RETRY_MS = 10000;  /* the font tried again this often while it cannot be read */
const POLL_MS = 500;          /* the speed read this often, and on every change */
const STALE_MS = 2000;        /* no speed for this long: back to BMW's window */
const FILES_MS = 1000;        /* the map settings and waze-on-cluster's status read this often */
const MAP_LOST_MS = 4000;     /* on the whole cluster: the phone's map not shown for this long: back to BMW's window */
const MAP_BACK_MS = 5000;     /* and not on the whole cluster again before this long after */
const RETRY_MS = 30000;       /* Vehicle2 asked again this often while it cannot be had */
const VEHICLE2 = ['de.bmw.infotainment.vehicle.Vehicle2', '1'];
const SPEED_SCALE = 0.015625; /* km/h a step of speedVehicleCentreOfGravity */
const SPEED_INVALID = 25601;  /* raw values from here (655.36 km/h; 65535: unknown) are no speed */
/* Why the map is not on the whole cluster, by code: the log's words. */
const WHY = {
    off: 'off',
    cluster: 'the map is off on the cluster in Maps on cluster',
    render: 'cluster-render not connected',
    old: 'this cluster-render cannot host the map in a layout with a mask and text',
    mask: 'cluster-render refused the map\'s masked host',
    route: 'BMW\'s own route guides',
    map: 'the phone\'s map is not shown',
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

/* Whether a waze-on-cluster status shows the phone's map: a live stream
 * with a picture, its layer shown or waiting for its slot (MapFeed::status:
 * showing, or starting once connected), and not BMW's route instead. */
function mapShown(w) {
    return !!w && typeof w === 'object' && !w.bmw_route && (w.state === 'showing' || w.state === 'starting');
}

/* The line under the box, from status(): the map on the whole cluster, or
 * why it is still in BMW's window. A host cluster-render keeps waiting says
 * why in its own words (PROTOCOL.md, the hosting event). */
function statusText(s) {
    if (!s) return '';
    switch (s.code) {
    case 'off': return t('Off');
    case 'cluster': return t('Cluster map: {0}', t('Off'));
    case 'render': return t('Waiting for Cluster renderer');
    case 'old': case 'mask': return t('Update Cluster renderer');
    case 'route': return t('Hidden while BMW navigation guides');
    case 'map': return t('Waiting for the phone');
    case 'speed': return t('No speed from the car');
    case 'font': return t("BMW font can't be read") + (s.fontError ? ` (${s.fontError})` : '');
    default: break;
    }
    if (s.hosting && s.hosting.state === 'live') return t('On the whole cluster');
    return t('Waiting: {0}', (s.hosting && s.hosting.reason) || '—');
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

/* Why glyph g, drawn at px pixels to the em, would not draw as a character:
 * a bitmap far larger than the em or far from the pen (an outline read
 * wrong), or a solid box half the em or more (no character the app draws
 * is one: it would draw a block, and its shadow a dark one); '' when it
 * draws as one. */
function oddGlyph(g, px) {
    if (!g || !g.w || !g.h) return '';
    if (g.w > 3 * px || g.h > 3 * px || g.left < -2 * px || g.left > 3 * px || g.top < -3 * px || g.top > 2 * px)
        return `${g.w}x${g.h} at ${g.left},${g.top}`;
    if (g.w * 2 >= px && g.h * 2 >= px) {
        let full = 0;
        for (let i = 0; i < g.pixels.length; i++) if (g.pixels[i] >= 250) full++;
        if (full >= 0.9 * g.w * g.h) return `a solid ${g.w}x${g.h} box`;
    }
    return '';
}

/* chars' glyphs and their shadow's as Font.fromGlyphs takes them (top from
 * the line's top), in a line just high enough, or null when the font lacks
 * one (missing: an array to collect those it lacks instead, skipped). A
 * glyph that would not draw as its character (oddGlyph) is left out when
 * odd is an array (each one's char and why pushed there), else counts as
 * missing. */
function speedGlyphs(font, ttf, px, chars, missing, odd) {
    const gs = [];
    for (const ch of Array.from(new Set(Array.from(chars)))) {
        const g = ttf.glyph(font, ch, px);
        const bad = oddGlyph(g, px);
        if (bad && odd) {
            odd.push(`${ch} (${bad})`);
            continue;
        }
        if (!g || bad) {
            if (!missing) return null;
            missing.push(ch);
            continue;
        }
        gs.push(Object.assign({ char: ch }, g));
    }
    if (!gs.length) return null;
    const above = Math.max.apply(null, gs.map((g) => (g.w ? -g.top : 0))) + SHADOW.r + 1;
    const below = Math.max.apply(null, gs.map((g) => (g.w ? g.top + g.h : 0))) + SHADOW.r + 1;
    const line = above + below;
    const at = (g) => Object.assign({}, g, { top: above + g.top });
    return { line, glyphs: gs.map(at), shadow: gs.map((g) => Object.assign(at(dilate(g, SHADOW.r)), { char: g.char })) };
}

/* The layout's safe area, in its own pixels: the part of the map the driver
 * sees whole and clear of this app's readouts (package/
 * cluster-map-layouts.json has it; tools/test_mask.js checks they agree). */
function layoutSafe() {
    return mask.safeRect(Object.assign({}, HOST, { src_x: 0, src_y: 0, src_w: LAYOUT.w, src_h: LAYOUT.h }), KEEP_OUT,
        LAYOUT.w, LAYOUT.h);
}

class FullView extends EventEmitter {
    /* opts: log; someipBuilders (oap-sdk's, for Vehicle2); widget (a
     * BcWidget); and for tests: ClusterRender, text ({ Font, Text }), ttf
     * (ttf_glyphs.js), settingFile,
     * stateFile, statusFile, fontPaths, readFile, writeFile, now,
     * setInterval/clearInterval. */
    constructor(opts) {
        super();
        this.log = opts.log;
        this.someip = opts.someipBuilders;
        this.ClusterRender = opts.ClusterRender || require('./cluster_render_client.js').ClusterRender;
        this.text = opts.text || require('./cluster_render_text.js');
        this.ttf = opts.ttf || require('./ttf_glyphs.js');
        this.settingFile = opts.settingFile || SETTING_FILE;
        this.stateFile = opts.stateFile || STATE_FILE;
        this.statusFile = opts.statusFile || WAZE_STATUS;
        this.readFile = opts.readFile || ((f) => fs.readFileSync(f, 'utf8'));
        this.writeFile = opts.writeFile || writeKept;
        this.now = opts.now || Date.now;
        this.setInterval = opts.setInterval || setInterval;
        this.clearInterval = opts.clearInterval || clearInterval;
        this.on_ = true;          /* the setting */
        try {
            const v = JSON.parse(this.readFile(this.settingFile));
            this.on_ = !(v && v.on === false);
        } catch (e) { /* none kept yet: on */ }
        this.clusterOn = true;    /* Maps on cluster has the map on the cluster */
        this.waze = null;         /* waze-on-cluster's last status; null: none */
        this.mapAt = -Infinity;   /* when it last showed the phone's map */
        this.mapBackAt = 0;       /* not on the whole cluster again before this (after the map went) */
        this.want = false;        /* the setting on with the map on the cluster: connected */
        this.kmh = null;          /* the last speed read; null: none */
        this.speedAt = -Infinity; /* when it was read */
        this.cr = null;
        this.hostRefused = '';    /* why cluster-render refused the map's host since its hello; '': it did not */
        this.layers = null;       /* { speed, speedShadow, unit, unitShadow } once made */
        this.shown = false;       /* the layers shown */
        this.hosted = false;      /* and the map hosted (once they are) */
        this.logged = new Set();  /* the fonts' and lines' log lines already written */
        this.why = 'off';         /* why not shown, for the log */
        this.code = 'off';        /* the same, as WHY's key; '' while shown */
        this.hosting = null;      /* the map's host as cluster-render tells it ({ state, reason }); null: not told */
        this.timers = [];
        this.proxy = null;
        this.retryAt = 0;
        this.fontPaths = opts.fontPaths || FONT_COPIES.concat([this.ttf.BMW_FONT]);
        this.fontError = '';      /* why the font could not be read, each path's reason; '' once read */
        this.fontTryAt = 0;       /* not tried again before this */
        this.whyKey = '';         /* why, the font's reason and the host's, as last told */
        this.font = null;         /* the BMW font read, for the widget's glyphs */
        this.widget = opts.widget || null;
        this.wl = null;           /* the widget's layers: { lang, texts: { key: Text }, fonts: [refs], shown: { key: string } } */
        if (this.widget) {
            this.widget.on('change', () => this._renderWidget());
            /* the BC button turns the page only while the pages show */
            this.widget.on('click', () => { if (this.shown) this.widget.next(); });
        }
    }

    start() {
        this._readFiles();
        /* they keep no process alive (the app's own work does) */
        const every = (fn, ms) => { const tm = this.setInterval(fn, ms); if (tm && tm.unref) tm.unref(); this.timers.push(tm); };
        every(() => this._readFiles(), FILES_MS);
        every(() => this._poll(), POLL_MS);
    }

    stop() {
        this.timers.forEach((tm) => this.clearInterval(tm));
        this.timers = [];
        this._disconnect();
    }

    /* The setting: true or false. */
    setting() {
        return this.on_;
    }

    /* The setting turned on or off, and kept. */
    setSetting(on) {
        on = !!on;
        if (on === this.on_) return;
        this.on_ = on;
        this.log.info(`full view: the setting ${on ? 'on' : 'off'}`);
        try {
            this.writeFile(this.settingFile, JSON.stringify({ on: on }) + '\n');
            this.writeFailed = false;
        } catch (e) {
            if (!this.writeFailed) this.log.warn(`full view: the setting not kept: ${e.message}`);
            this.writeFailed = true;
        }
        this.emit('change');
        this._wantNow();
    }

    status() {
        return { on: this.on_, want: this.want, shown: this.shown, hosted: this.hosted, why: this.why, code: this.code,
            kmh: this.kmh, hosting: this.hosting, fontError: this.fontError };
    }

    /* Maps on cluster's map settings and waze-on-cluster's status. */
    _readFiles() {
        let s;
        try { s = readSettings(this.readFile(this.stateFile)); } catch (e) { s = {}; }
        this.clusterOn = s.cluster !== 0;
        let w = null;
        try { w = JSON.parse(this.readFile(this.statusFile)); } catch (e) { w = null; }
        this.waze = w && typeof w === 'object' && w.ev === 'status' ? w : null;
        if (mapShown(this.waze)) this.mapAt = this.now();
        this._wantNow();
    }

    _wantNow() {
        const want = this.on_ && this.clusterOn;
        if (want !== this.want) {
            this.want = want;
            this.log.info(`full view: ${want ? 'wanted' : 'not wanted'}`);
            if (want) {
                this._connect();
                this._startSpeed();
            } else {
                this._disconnect();
            }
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
        const cr = new this.ClusterRender(APP);
        this.cr = cr;
        /* the client makes its layers again after a reconnect, as last set;
         * a service's hello forgets a refusal of the one before */
        cr.on('ready', () => {
            if (this.cr !== cr) return;
            this.hostRefused = '';
            this._update();
        });
        cr.on('disconnected', () => this._update());
        cr.on('hosting', (target, ev) => {
            /* only of the host this app holds (a late one of a host ended is not) */
            if (target !== 'map' || this.cr !== cr || !this.hosted) return;
            this.log.info(`full view: the map's host ${ev.state}${ev.reason ? ': ' + ev.reason : ''}`);
            this.hosting = { state: ev.state, reason: ev.reason || '' };
            this.emit('change');
        });
        cr.on('refused', (op, ref, why) => {
            this.log.warn(`full view: cluster-render refused ${op}: ${why}`);
            /* the map's host refused (its mask, on a renderer that cannot
             * draw it): the service ended it and the client forgot it; not
             * sent again until the next hello */
            if (op === 'host' && this.cr === cr && this.hosted) {
                this.hosted = false;
                this.hosting = null;
                this.hostRefused = why || 'refused';
                this._update();
            }
        });
        cr.connect();
    }

    _disconnect() {
        if (!this.cr) return;
        if (this.hosted) this.cr.unhost('map');
        this.cr.close();
        this.cr = null;
        this.hostRefused = '';
        this.layers = null;
        this.wl = null;
        this.shown = false;
        this.hosted = false;
        this.hosting = null;
    }

    /* A font of glyphs in a line `line` high, logged once with its glyphs
     * and atlas; null, logged, when it cannot be made (past the service's
     * 1024 glyphs a font, or an atlas past 2048x2048). */
    _font(name, line, glyphs) {
        let f = null, why = '';
        if (glyphs.length > MAX_FONT_GLYPHS) why = `${glyphs.length} glyphs, more than ${MAX_FONT_GLYPHS}`;
        else {
            try {
                f = this.text.Font.fromGlyphs(line, glyphs);
            } catch (e) {
                why = e.message;
            }
        }
        const said = f ? `the ${name} font: ${f.glyphs.size} glyphs, line ${line}, atlas ${f.w}x${f.h}` :
            `the ${name} font not made: ${why}`;
        if (!this.logged.has(said)) {
            this.logged.add(said);
            this.log[f ? 'info' : 'warn'](`full view: ${said}`);
        }
        return f;
    }

    /* A font and its shadow's of gl (speedGlyphs()) as assets on the panel:
     * { f, ref, s, sref, line }, or null (neither sent) when one cannot be
     * made. */
    _fontPair(name, gl) {
        const f = this._font(name, gl.line, gl.glyphs), s = f && this._font(name + ' shadow', gl.line, gl.shadow);
        if (!f || !s) return null;
        return { f: f, ref: f.asset(this.cr, 'panel'), s: s, sref: s.asset(this.cr, 'panel'), line: gl.line };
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
                this.font = o.font;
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
        const d = this._fontPair('speed', g), un = d && this._fontPair('unit', u);
        if (!d || !un) {
            if (d) [d.ref, d.sref].forEach((r) => { if (r) this.cr.drop(r); });
            this.fontError = 'its glyphs make no font';
            this.fontTryAt = this.now() + FONT_RETRY_MS;
            return false;
        }
        this.fontError = '';
        const { Text } = this.text;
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
        this._makeWidgetLayers();
        return true;
    }

    /* The widget's layers for the display language: the titles' and labels'
     * glyphs (their words) and the values' (numbers and units, the same in
     * every language), each font with a shadow, the pages' words in English
     * where the font lacks a letter of the language's. A glyph that would
     * not draw as its character (oddGlyph: a box) is left out, logged. Made
     * again when the language changes. */
    _makeWidgetLayers() {
        if (!this.widget || !this.font || !this.cr) return;
        const lang = i18n.language();
        if (this.wl && this.wl.lang === lang) return;
        this._dropWidgetLayers();
        const bc = require('./bc_widget.js');
        const missing = [], odd = [];
        let english = false;
        let lab = speedGlyphs(this.font, this.ttf, WIDGET_LABEL_PX, bc.labelTexts(), missing, odd);
        if (missing.length) {
            english = true;
            this.log.info(`full view: the BMW font lacks ${missing.length} letters of ${lang}: the pages in English`);
            this.widget.english = true;
            odd.length = 0;
            lab = speedGlyphs(this.font, this.ttf, WIDGET_LABEL_PX, bc.labelTexts((w) => w), [], odd);
        } else {
            this.widget.english = false;
        }
        const val = speedGlyphs(this.font, this.ttf, WIDGET_VALUE_PX, bc.valueTexts(), [], odd);
        const said = `glyphs left out of the pages: ${odd.join(', ')}`;
        if (odd.length && !this.logged.has(said)) {
            this.logged.add(said);
            this.log.warn(`full view: ${said}`);
        }
        if (!lab || !val) return;
        const { Text } = this.text;
        const L = this._fontPair('label', lab), V = L && this._fontPair('value', val);
        const fonts = [].concat(L ? [L.ref, L.sref] : [], V ? [V.ref, V.sref] : []);
        if (!L || !V) {
            fonts.forEach((r) => { if (r) this.cr.drop(r); });
            return;
        }
        const black = [0, 0, 0, SHADOW.alpha], white = [1, 1, 1, 1];
        const texts = {};
        const line = (key, F, y, color) => {
            const at = { target: 'panel', klass: 'overlay', x: WIDGET.x, y: y, w: WIDGET.w, h: F.line, align: 'left',
                maxGlyphs: WIDGET_GLYPHS, visible: this.shown };
            texts[key + 'Shadow'] = new Text(this.cr, F.s, F.sref, Object.assign({}, at, { z: 12, x: at.x + 1, y: at.y + 2, color: black }));
            texts[key] = new Text(this.cr, F.f, F.ref, Object.assign({}, at, { z: 13, color: color }));
        };
        line('title', L, WIDGET.title, WIDGET_TITLE_RGBA);
        for (let i = 0; i < 3; i++) {
            line('label' + i, L, WIDGET.label + i * WIDGET.row, WIDGET_LABEL_RGBA);
            line('value' + i, V, WIDGET.value + i * WIDGET.row, white);
        }
        this.wl = { lang: lang, english: english, texts: texts, fonts: fonts, shown: {} };
        this._renderWidget();
    }

    _dropWidgetLayers() {
        if (!this.wl) return;
        Object.keys(this.wl.texts).forEach((k) => this.wl.texts[k].drop());
        if (this.cr) this.wl.fonts.forEach((r) => { if (r) this.cr.drop(r); });
        this.wl = null;
    }

    /* The page into the widget's lines; a line sent only when it changed. */
    _renderWidget() {
        if (!this.wl) return;
        const p = this.widget.page();
        const lines = { title: p.title };
        for (let i = 0; i < 3; i++) {
            const r = p.rows[i] || ['', ''];
            lines['label' + i] = r[0];
            lines['value' + i] = r[1];
        }
        Object.keys(lines).forEach((k) => {
            if (this.wl.shown[k] === lines[k]) return;
            this.wl.shown[k] = lines[k];
            /* false: more glyphs than the layer holds, or wider than its rect (shown cut) */
            const fits = this.wl.texts[k].set(lines[k]);
            this.wl.texts[k + 'Shadow'].set(lines[k]);
            const said = `"${lines[k]}" does not fit its line (${WIDGET.w} px, ${WIDGET_GLYPHS} glyphs): shown cut`;
            if (!fits && this.wl.texts[k].ref && !this.logged.has(said)) {
                this.logged.add(said);
                this.log.warn(`full view: ${said}`);
            }
        });
    }

    /* Whether the phone's map counts as shown: while on the whole cluster,
     * until it has not been for MAP_LOST_MS (a host moves waze-on-cluster's
     * layer, which may wait or stall a moment); else as its status says now,
     * MAP_BACK_MS after it went. */
    _mapOk(now) {
        if (mapShown(this.waze)) return this.shown || now >= this.mapBackAt;
        return this.shown && now - this.mapAt <= MAP_LOST_MS;
    }

    /* The app's layers, every one, shown or hidden. */
    _showLayers(cr, show) {
        if (this.layers)
            Object.keys(this.layers).forEach((k) => { if (this.layers[k].ref) cr.set(this.layers[k].ref, { visible: show }); });
        if (this.wl)
            Object.keys(this.wl.texts).forEach((k) => { if (this.wl.texts[k].ref) cr.set(this.wl.texts[k].ref, { visible: show }); });
    }

    /* Shown when wanted, connected to a service that draws it (a masked
     * host in a layout, and text), with the phone's map, a fresh speed and the BMW font;
     * the map hosted while shown. Else the host ended and the layers
     * hidden. */
    _update() {
        const cr = this.cr;
        const now = this.now();
        let code = '';
        if (!this.on_) code = 'off';
        else if (!this.clusterOn) code = 'cluster';
        else if (!cr || !cr.ready) code = 'render';
        else if (!cr.hostLayers || !cr.hostMask || !cr.hostLayout || !cr.texts) code = 'old';
        else if (this.hostRefused) code = 'mask';
        else if (this.waze && this.waze.bmw_route) code = 'route';
        else if (!this._mapOk(now)) code = 'map';
        else if (this.kmh === null || now - this.speedAt > STALE_MS) code = 'speed';
        else if (!this._makeLayers()) code = 'font';
        const why = code ? WHY[code] : '';
        const show = !code;
        if (show) {
            const s = String(shownKmh(this.kmh));
            this.layers.speed.set(s);
            this.layers.speedShadow.set(s);
            this._makeWidgetLayers();   /* again after a change of language */
        }
        /* The client keeps what is set (and sends it once connected): hidden
         * and unhosted also while it is not connected, so a reconnect brings
         * back only what is still wanted (and never a host without its mask
         * to a service that would draw it unmasked). The host goes first,
         * and comes last, once the layers it is drawn under (its anchor) are
         * shown. */
        if (!show && this.hosted) {
            if (cr) cr.unhost('map');
            this.hosted = false;
            this.hosting = null;
        }
        if (show !== this.shown) {
            if (cr) this._showLayers(cr, show);
            this.shown = show;
            if (!show && code === 'map') this.mapBackAt = now + MAP_BACK_MS;
            this.log.info(`full view: ${show ? 'the map on the whole cluster' : 'the map in BMW\'s window (' + why + ')'}`);
        }
        if (show && !this.hosted) {
            cr.host('panel', HOST);
            this.hosted = true;
            this.hosting = null;   /* a new host is told again from the start */
        }
        const key = why + (code === 'font' ? ': ' + this.fontError : '') + (code === 'mask' ? ': ' + this.hostRefused : '');
        const changed = key !== this.whyKey;
        this.whyKey = key;
        this.why = why;
        this.code = code;
        if (changed) this.emit('change');
    }
}

module.exports = { FullView, APP, HOST, LAYOUT, CARD, SPEED, UNIT, WIDGET, KEEP_OUT, WHY, FONT_COPIES, FONT_RETRY_MS, STALE_MS,
    MAP_LOST_MS, MAP_BACK_MS, SETTING_FILE, STATE_FILE, WAZE_STATUS, shownKmh, speedOf, mapShown, readSettings,
    speedGlyphs, oddGlyph, dilate, statusText, layoutSafe };
