// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';
/**
 * Drives src/fullview.js (the map on the whole cluster) with a fake
 * cluster-render client, a fake Vehicle2, fake files (the setting, Maps on
 * cluster's map settings, waze-on-cluster's status), a fake map-size hold
 * and fake glyphs, and checks src/ttf_glyphs.js on a TrueType font of this
 * machine when it has one.
 *
 *   node tools/test_fullview.js
 *
 * Covers: on by default (no setting kept), off when kept off; the map size
 * held from the start while on, given back only when the setting goes off
 * (never for a hide); the map off on the cluster in Maps on cluster: not
 * connected; on: connected as the app, the mask made once cluster-render
 * has host_layers, text and render_state (the whole panel, the app's lowest
 * layer, hidden, the multiplying blend), the layers shown once
 * waze-on-cluster shows the phone's map and a speed was read, and the map
 * hosted on the panel (HOST, no mask fields) only once the mask is drawn,
 * ended while it is not; the speed as the stock speedometer reads it; back
 * to BMW's window, the map size kept, for each of: BMW's route guiding, the
 * phone's map not shown (after MAP_LOST_MS, and not back before
 * MAP_BACK_MS), no status from waze-on-cluster, no speed for STALE_MS, a
 * service without text, host_layers or render_state, the mask refused, the
 * connection lost; a standstill (no change to tell) kept by the polled
 * reads; the BMW font tried at the fullview tool's copy, patchd's, then
 * BMW's own, again every FONT_RETRY_MS; the setting off: closed and the map
 * size given back, kept off; the line under the box for each state, the
 * host's own state included.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const SRC = path.join(__dirname, '..', 'src');
const fv = require(path.join(SRC, 'fullview.js'));
const mask = require(path.join(SRC, 'mask.js'));
const ttf = require(path.join(SRC, 'ttf_glyphs.js'));
const text = require(path.join(SRC, 'cluster_render_text.js'));

let checks = 0;
const ok = (cond, msg) => { checks++; assert(cond, msg); };
const eq = (got, want, msg) => { checks++; assert.deepStrictEqual(got, want, msg); };

const CLASSES = ['ambient', 'content', 'overlay', 'alert'];

class FakeCr extends EventEmitter {
    constructor(app) {
        super();
        FakeCr.last = this;
        this.app = app;
        this.ready = false;
        this.hostLayers = true;
        this.texts = true;
        this.renderState = true;
        this.refs = 1;
        this.layers = new Map();
        this.hosts = new Map();
        this.sent = [];          /* host and unhost, in order */
        this.connected = 0;
        this.closed = 0;
        this.maskNext = 'shown'; /* the mask's state once made visible (the service's layer event) */
    }
    connect() { this.connected++; }
    close() { this.closed++; this.ready = false; }
    effect(o) { const r = this.refs++; this.layers.set(r, { kind: 'effect', o, visible: o.visible !== false }); return r; }
    font(o) { const r = this.refs++; this.layers.set(r, { kind: 'font', o }); return r; }
    text(o) { const r = this.refs++; this.layers.set(r, { kind: 'text', o, text: '', visible: o.visible !== false }); return r; }
    setText(r, s) { this.layers.get(r).text = s; return true; }
    textStyle() {}
    set(r, o) {
        const l = this.layers.get(r);
        if (!('visible' in o)) return;
        l.visible = o.visible;
        /* the service tells a layer's state later, never inside the call */
        if (l.kind === 'effect') setImmediate(() => this.emit('layer', r, o.visible ? this.maskNext : 'hidden', ''));
    }
    host(into, o) { this.sent.push('host'); this.hosts.set(o.target, Object.assign({ into }, o)); return true; }
    unhost(t) { this.sent.push('unhost'); this.hosts.delete(t); }
    drop(r) { this.layers.delete(r); }
    hello(flags) { Object.assign(this, flags || {}); this.ready = true; this.emit('ready'); }
    lost() { this.ready = false; this.emit('disconnected'); }
    texts_() { return [...this.layers.values()].filter((l) => l.kind === 'text'); }
    effects() { return [...this.layers.entries()].filter(([, l]) => l.kind === 'effect'); }
    shownCount() { return [...this.layers.values()].filter((l) => (l.kind === 'text' || l.kind === 'effect') && l.visible).length; }
}

class FakeMapSize extends EventEmitter {
    constructor() { super(); this.calls = []; this.held = false; }
    hold() { this.calls.push('hold'); this.held = true; }
    release() { this.calls.push('release'); this.held = false; }
    close() { this.calls.push('close'); this.held = false; }
    status() { return { state: this.held ? 'held' : 'off', reason: '' }; }
}

/* glyphs of a fake font: every char a filled 10x20 box above the baseline;
 * the fonts at paths in `have` read, the others ENOENT */
const fakeTtf = {
    BMW_FONT: '/fake/BMWTARG.ttf',
    have: null,
    opened: [],
    open(p) { this.opened.push(p); return this.have && !this.have.has(p) ? { font: null, error: 'ENOENT' } : { font: {}, error: '' }; },
    glyph(font, ch, px) { return { w: 10, h: 20, left: 0, top: -20, advance: 12, pixels: Buffer.alloc(200, 255) }; }
};

const SETTING = '/fake/fullview.json', STATE = '/fake/map.state.conf', STATUS = '/fake/status.json';
const wazeStatus = (state, extra) => JSON.stringify(Object.assign({ ev: 'status', state: state, target: 'map', page: 'map',
    reason: '', cluster: 1, hud: 0 }, extra || {}));

function rig(files) {
    const r = { now: 1000, intervals: [], logs: [] };
    r.files = Object.assign({ [STATE]: 'cluster = 1\nhud = 0\n', [STATUS]: wazeStatus('showing') }, files || {});
    r.speed = { value: null, fail: false, subs: [] };
    r.someip = {
        buildTypedProxy: (iface, inst) => {
            r.proxyFor = [iface, inst];
            return Promise.resolve({
                init: () => Promise.resolve(),
                waitUntilAvailable: () => Promise.resolve(),
                statusCarSpeed2: {
                    subscribe: (cb) => { r.speed.subs.push(cb); return Promise.resolve(); },
                    getValue: () => (r.speed.fail || !r.speed.value ? Promise.reject(new Error('no value')) : Promise.resolve(r.speed.value))
                }
            });
        }
    };
    r.mapSize = new FakeMapSize();
    const log = { info: (m) => r.logs.push('info: ' + m), warn: (m) => r.logs.push('warn: ' + m) };
    FakeCr.last = null;
    r.view = new fv.FullView({
        log, someipBuilders: r.someip, ClusterRender: FakeCr, text, ttf: fakeTtf, mapSize: r.mapSize,
        settingFile: SETTING, stateFile: STATE, statusFile: STATUS,
        readFile: (f) => { if (r.files[f] === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return r.files[f]; },
        writeFile: (f, s) => { r.files[f] = s; },
        now: () => r.now,
        setInterval: (fn, ms) => { r.intervals.push({ fn, ms }); return r.intervals.length; }, clearInterval: () => {}
    });
    r.tick = () => r.intervals.forEach((i) => i.fn());
    r.flush = () => new Promise((res) => setImmediate(res));
    r.send = (kmh) => r.speed.subs.forEach((cb) => cb({ speedVehicleCentreOfGravity: Math.round(kmh / 0.015625) }));
    r.line = () => fv.statusText(r.view.status());
    r.code = () => r.view.status().code;
    return r;
}

/* On the whole cluster: cluster-render connected, the mask drawn, a speed read. */
async function live(r) {
    r.view.start();
    await r.flush();
    FakeCr.last.hello({});
    r.send(50);
    await r.flush();
    return FakeCr.last;
}

async function main() {
    /* ---- the shown speed and the values ---- */
    eq([0, 0.5, 0.8, 50, 100, 130].map(fv.shownKmh), [0, 0, 2, 53, 104, 135], 'the speed as the stock speedometer reads');
    eq(fv.speedOf({ speedVehicleCentreOfGravity: 3200 }), 50, '3200 steps: 50 km/h');
    eq([fv.speedOf({ speedVehicleCentreOfGravity: 65535 }), fv.speedOf({ speedVehicleCentreOfGravity: 25601 }), fv.speedOf(null), fv.speedOf({})],
        [null, null, null, null], 'no speed: unknown, past 400 km/h, no value');
    eq(fv.readSettings('cluster = 1\ncluster_view=1\nhud = 0\n junk\n'), { cluster: 1, cluster_view: 1, hud: 0 }, 'the settings file');
    eq(['showing', 'starting', 'idle', 'frozen', 'error', 'off', 'unsupported'].map((s) => fv.mapShown({ ev: 'status', state: s })),
        [true, true, false, false, false, false, false], 'the phone\'s map shown: showing, or starting (its layer waiting for its slot)');
    eq([fv.mapShown({ state: 'showing', bmw_route: 1 }), fv.mapShown(null)], [false, false], 'not while BMW\'s route guides; none without a status');
    eq(fv.HOST, { target: 'map', x: 144, y: 76, w: 1632, h: 540, src_x: 0, src_y: 50, src_w: 1088, src_h: 360 },
        'the host: the map\'s rows 50-410 at 1.5 times over the panel\'s middle, no mask fields');
    eq([fv.SETTING_FILE.indexOf('/var/opt/public/oap/oap_'), /\/data\/fullview\.json$/.test(fv.SETTING_FILE)], [0, true],
        'the setting kept in the app\'s data folder');
    eq([fv.STATE_FILE, fv.WAZE_STATUS], ['/var/opt/waze-on-cluster/map.state.conf', '/run/waze-on-cluster/status.json'],
        'Maps on cluster\'s map settings and waze-on-cluster\'s status');

    /* ---- on by default ---- */
    let r = rig();
    eq(r.view.setting(), true, 'no setting kept: on');
    r.view.start();
    eq(r.mapSize.calls, ['hold'], 'on: the map size held from the start');
    ok(FakeCr.last && FakeCr.last.connected === 1 && FakeCr.last.app === 'robertn_fullview', 'on: connected to cluster-render as the app');
    await r.flush();
    eq(r.proxyFor, ['de.bmw.infotainment.vehicle.Vehicle2', '1'], 'the speed from Vehicle2');
    eq([r.code(), r.line()], ['render', 'Waiting for Cluster renderer'], 'not connected yet: the line says so');
    r.view.stop();
    eq([r.mapSize.calls.slice(-1)[0], FakeCr.last.closed], ['close', 1], 'stopped: the map size\'s connection closed with the app\'s');

    /* ---- kept off ---- */
    r = rig({ [SETTING]: '{"on":false}\n' });
    r.view.start();
    eq([r.view.setting(), FakeCr.last, r.mapSize.held, r.line()], [false, null, false, 'Off'], 'kept off: nothing connected, no map size, Off');
    eq(rig({ [SETTING]: 'not json' }).view.setting(), true, 'a setting that does not read: on');

    /* ---- the map off on the cluster ---- */
    r = rig({ [STATE]: 'cluster = 0\nhud = 1\n' });
    r.view.start();
    eq([FakeCr.last, r.code(), r.line()], [null, 'cluster', 'Cluster map: Off'], 'the map off on the cluster: not connected, says so');
    eq(r.mapSize.calls, ['hold'], 'the map size held all the same (the setting is on)');
    r = rig({ [STATE]: undefined });
    r.view.start();
    ok(FakeCr.last, 'no map settings saved: the map on the cluster (the default)');

    /* ---- on ---- */
    r = rig();
    r.view.start();
    await r.flush();
    let cr = FakeCr.last;
    cr.hello({ renderState: false });
    eq([r.code(), r.line(), cr.effects().length], ['old', 'Update Cluster renderer', 0], 'no render_state: an older cluster-render, no mask');
    cr.hello({ renderState: true, texts: false });
    eq(r.code(), 'old', 'no text: the same');
    cr.hello({ texts: true, hostLayers: false });
    eq(r.code(), 'old', 'no host_layers: the same');
    cr.hello({ hostLayers: true });
    const effects = cr.effects();
    eq(effects.length, 1, 'all three: the mask made');
    const [maskRef, m] = effects[0];
    eq([m.o.target, m.o.x, m.o.y, m.o.w, m.o.h, m.o.klass, m.visible], ['panel', 0, 0, 1920, 720, 'content', false],
        'the mask: the whole panel, class content, hidden');
    eq([m.o.blend_src, m.o.blend_dst, m.o.blend_src_alpha, m.o.blend_dst_alpha], ['zero', 'src_alpha', 'zero', 'src_alpha'],
        'drawn multiplying what is under it, colour and alpha, by its alpha');
    eq(m.o.fs, mask.MASK_FS, 'with the mask\'s shader');
    eq([r.code(), r.line()], ['speed', 'No speed from the car'], 'connected, no speed: BMW\'s window');
    eq([cr.hosts.size, cr.texts_().length], [0, 0], 'nothing hosted, no text made');
    let changes = 0;
    r.view.on('change', () => { changes++; });
    cr.maskNext = 'waiting';
    r.send(50);
    ok(changes >= 1 && r.code() === '', 'a speed: shown, told');
    eq(cr.shownCount(), 5, 'the mask, the speed, the unit and their shadows shown');
    eq([cr.hosts.size, r.view.status().hosted], [0, false], 'the map not hosted before the mask is drawn');
    eq(r.line(), 'Waiting: \u2014'.replace('\u2014', 'waiting'), 'the line: waiting');
    await r.flush();
    cr.emit('layer', maskRef, 'waiting', 'panel is taken');
    eq([cr.hosts.size, r.line()], [0, 'Waiting: waiting: panel is taken'], 'the mask waiting: still not hosted, in cluster-render\'s words');
    cr.emit('layer', maskRef + 100, 'shown', '');
    eq(cr.hosts.size, 0, 'another layer\'s state is not the mask\'s');
    cr.emit('layer', maskRef, 'shown', '');
    cr.maskNext = 'shown';
    const h = cr.hosts.get('map');
    eq(h, Object.assign({ into: 'panel' }, fv.HOST), 'the mask drawn: the map hosted on the panel, at HOST');
    ok(!Object.keys(h).some((k) => /^mask/.test(k)), 'no mask fields: the app masks it');
    eq(r.line(), 'Waiting: \u2014', 'hosted, cluster-render not heard yet');
    cr.emit('hosting', 'map', { state: 'waiting', reason: 'panel is not on screen (off)' });
    eq(r.line(), 'Waiting: panel is not on screen (off)', 'a waiting host: cluster-render\'s reason');
    cr.emit('hosting', 'hud', { state: 'live' });
    eq(r.view.status().hosting.state, 'waiting', 'another target\'s host: not this one');
    cr.emit('hosting', 'map', { state: 'live' });
    eq(r.line(), 'On the whole cluster', 'live: on the whole cluster');
    /* the stack: the mask the app's lowest layer, so the map's anchor; every layer over the host's rect */
    const rank = (o) => CLASSES.indexOf(o.klass || 'content') * 10000 + (o.z || 0);
    const texts = cr.texts_();
    ok(texts.every((l) => rank(l.o) > rank(m.o)), 'the mask below every text layer: the anchor the map is drawn under');
    ok(texts.every((l) => l.o.target === 'panel' && l.o.klass === 'overlay' && l.o.x >= h.x && l.o.y >= h.y &&
        l.o.x + l.o.w <= h.x + h.w && l.o.y + l.o.h <= h.y + h.h), 'the readouts inside the host\'s rect, over the map');
    eq(texts.map((l) => l.text).sort(), ['53', '53', 'km/h', 'km/h'], 'the speed as the stock speedometer reads it, and km/h');
    eq([...cr.layers.values()].filter((l) => l.kind === 'font').length, 4, 'four fonts: the digits, the unit and their shadows');

    /* ---- a standstill: no change told, the polled reads keep it ---- */
    r.speed.value = { speedVehicleCentreOfGravity: 0 };
    r.now += 1500;
    r.tick();
    await r.flush();
    await r.flush();
    r.now += 1500;
    r.tick();
    await r.flush();
    ok(r.view.status().shown && cr.hosts.has('map'), 'read every poll: still shown at a standstill');
    eq(texts.filter((l) => /^\d+$/.test(l.text)).map((l) => l.text), ['0', '0'], 'the standstill reads 0');

    /* ---- BMW's own route: at once ---- */
    r.files[STATUS] = wazeStatus('idle', { bmw_route: 1 });
    r.tick();
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount()], [false, false, 0], 'BMW\'s route guides: unhosted, every layer hidden');
    eq(cr.sent.slice(-2), ['host', 'unhost'], 'the host ended');
    eq(r.line(), 'Hidden while BMW navigation guides', 'the line: why');
    eq(r.mapSize.calls, ['hold'], 'the map size kept');
    await r.flush();
    r.files[STATUS] = wazeStatus('showing');
    r.tick();
    await r.flush();
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount()], [true, true, 5], 'its route done, the map back: on the whole cluster again');

    /* ---- the phone's map not shown: after MAP_LOST_MS, not back before MAP_BACK_MS ---- */
    /* time passes with a fresh speed all along */
    const later = async (ms) => { r.now += ms; r.send(50); r.tick(); await r.flush(); };
    r.files[STATUS] = wazeStatus('idle', { reason: 'no stream' });
    await later(fv.MAP_LOST_MS - 500);
    ok(r.view.status().shown, 'the map gone a moment (a host moves its layer): still on the whole cluster');
    await later(1000);
    eq([r.view.status().shown, cr.hosts.has('map'), r.code(), r.line()], [false, false, 'map', 'Waiting for the phone'],
        'gone for MAP_LOST_MS: BMW\'s window, the line says so');
    eq(r.mapSize.calls, ['hold'], 'the map size kept');
    r.files[STATUS] = wazeStatus('starting', { reason: 'the stock map holds the slot' });
    await later(1000);
    eq(r.view.status().shown, false, 'the map back: not again before MAP_BACK_MS');
    await later(fv.MAP_BACK_MS);
    eq([r.view.status().shown, cr.hosts.has('map')], [true, true], 'then on the whole cluster (starting: the stream live, its slot taken)');
    /* waze-on-cluster not running: no status */
    delete r.files[STATUS];
    await later(fv.MAP_LOST_MS + 1);
    eq([r.view.status().shown, r.code()], [false, 'map'], 'no status from waze-on-cluster: BMW\'s window');
    r.files[STATUS] = wazeStatus('showing');
    await later(fv.MAP_BACK_MS);
    ok(r.view.status().shown, 'back');

    /* ---- no speed for STALE_MS ---- */
    r.speed.fail = true;
    r.now += fv.STALE_MS + 100;
    r.tick();
    await r.flush();
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount()], [false, false, 0], 'a stale speed: unhosted, the layers hidden');
    eq(r.line(), 'No speed from the car', 'the line: no speed');
    r.speed.fail = false;
    r.send(80);
    await r.flush();
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount()], [true, true, 5], 'the speed back: shown again');
    eq([cr.texts_().length, cr.effects().length], [4, 1], 'the same layers, none made again');
    eq(r.mapSize.calls, ['hold'], 'the map size kept through every hide');

    /* ---- the mask not drawn, or refused ---- */
    cr.emit('layer', maskRef, 'suspended', 'below an exclusive layer');
    eq([cr.hosts.has('map'), cr.shownCount(), r.line()], [false, 5, 'Waiting: suspended: below an exclusive layer'],
        'the mask not drawn (suspended): the host ended at once, the layers kept');
    cr.emit('layer', maskRef, 'shown', '');
    eq(cr.hosts.has('map'), true, 'drawn again: hosted again');
    cr.emit('refused', 'layer', maskRef, 'the renderer refused the shader');
    eq([r.view.status().shown, cr.hosts.has('map'), r.code(), r.line()], [false, false, 'mask', 'Update Cluster renderer'],
        'the mask refused: BMW\'s window');

    /* ---- the connection lost ---- */
    r = rig();
    cr = await live(r);
    ok(r.view.status().hosted, 'on the whole cluster again');
    cr.lost();
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount(), r.code()], [false, false, 0, 'render'],
        'disconnected: hidden and unhosted, so a reconnect brings back only what is wanted');
    cr.hello({});
    r.send(50);
    await r.flush();
    eq([r.view.status().hosted, cr.effects().length], [true, 1], 'connected again: shown, the mask drawn, hosted');

    /* ---- the setting off and on ---- */
    r.view.setSetting(false);
    eq([r.files[SETTING], r.mapSize.calls, cr.closed, cr.hosts.has('map')], ['{"on":false}\n', ['hold', 'release'], 1, false],
        'off: kept, the map size given back, unhosted and closed');
    eq([r.view.status().on, r.line()], [false, 'Off'], 'the line: Off');
    r.view.setSetting(false);
    eq(r.mapSize.calls.length, 2, 'off again: nothing');
    r.view.setSetting(true);
    eq([r.files[SETTING], r.mapSize.calls.slice(-1)[0], FakeCr.last !== cr], ['{"on":true}\n', 'hold', true],
        'on: kept, held again, connected anew');

    /* ---- the BMW font ---- */
    fakeTtf.have = new Set();
    fakeTtf.opened = [];
    r = rig();
    r.view.start();
    await r.flush();
    FakeCr.last.hello({});
    r.send(30);
    eq([r.view.status().shown, r.view.status().why, FakeCr.last.hosts.size], [false, 'no BMW font', 0], 'no BMW font: BMW\'s window');
    eq(r.line(), "BMW font can't be read (ENOENT, ENOENT, ENOENT)", 'the line: the font, with each path\'s reason');
    eq(fakeTtf.opened, ['/dev/shm/fullview/BMWTARG.ttf', '/dev/shm/waze-on-cluster/BMWTARG.ttf', '/fake/BMWTARG.ttf'],
        'the fullview tool\'s copy first, then patchd\'s, then BMW\'s own');
    fakeTtf.have = new Set(['/dev/shm/waze-on-cluster/BMWTARG.ttf']);
    const tried = fakeTtf.opened.length;
    r.now += fv.FONT_RETRY_MS / 2;
    r.send(30);
    eq([r.view.status().shown, fakeTtf.opened.length], [false, tried], 'not tried again before FONT_RETRY_MS');
    r.now += fv.FONT_RETRY_MS;
    r.send(30);
    await r.flush();
    eq([r.view.status().shown, r.view.status().fontError, FakeCr.last.hosts.has('map')], [true, '', true],
        'tried again later (copied meanwhile): shown');
    eq(fakeTtf.opened.slice(tried), ['/dev/shm/fullview/BMWTARG.ttf', '/dev/shm/waze-on-cluster/BMWTARG.ttf'], 'in the same order');
    ok(r.logs.some((l) => /warn: full view: the BMW font/.test(l)) && r.logs.some((l) => /the BMW font from \/dev\/shm\/waze-on-cluster/.test(l)),
        'and the log says so');
    fakeTtf.have = null;

    /* ---- a real TrueType font, when this machine has one ---- */
    const fonts = ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/TTF/DejaVuSans.ttf',
        'C:/Windows/Fonts/arial.ttf'].filter((f) => fs.existsSync(f));
    if (fonts.length) {
        const font = ttf.load(fonts[0]);
        ok(font && font.unitsPerEm > 0, `${fonts[0]} parsed`);
        const g = ttf.glyph(font, '8', 84);
        ok(g && g.w > 20 && g.h > 40 && g.top < 0 && g.advance > 0, 'an 8 at 84 px: a glyph above the baseline');
        const ink = g.pixels.reduce((a, v) => a + (v > 128), 0);
        ok(ink > g.w * g.h * 0.15 && ink < g.w * g.h * 0.85, 'with ink and holes');
        const sg = fv.speedGlyphs(font, ttf, 84, '0123456789-');
        const f = text.Font.fromGlyphs(sg.line, sg.glyphs);
        ok(f.w <= 2048 && f.h <= 2048 && sg.glyphs.every((x) => x.top >= 0 && x.top + x.h <= sg.line), 'the digits fit their line and an atlas');
        eq(ttf.glyph(font, '\u{10fff0}', 84), null, 'a char the font lacks: none');
    } else {
        console.log('(no TrueType font on this machine: the parser not checked)');
    }
    eq(ttf.parse(Buffer.from('not a font at all, nothing like one, not even close to sixty-four bytes long....')), null, 'not a font: null');

    console.log(`test_fullview: ${checks} checks passed`);
}

main().catch((e) => {
    console.error('FAIL', e);
    process.exit(1);
});
