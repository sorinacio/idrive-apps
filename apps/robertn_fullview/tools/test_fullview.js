// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';
/**
 * Drives src/fullview.js (the map on the whole cluster) with a fake
 * cluster-render client, a fake Vehicle2, fake files (the setting, Maps on
 * cluster's map settings, waze-on-cluster's status) and fake glyphs, and checks src/ttf_glyphs.js on a TrueType font of this
 * machine when it has one.
 *
 *   node tools/test_fullview.js
 *
 * Covers: on by default (no setting kept), off when kept off; the map off on
 * the cluster in Maps on cluster: not connected; on: connected as the app,
 * nothing shown or hosted on a cluster-render without host_layers,
 * host_mask, host_layout or text, no effect layer of the app's at all, the
 * layers shown once waze-on-cluster shows the phone's map and a speed was
 * read, then the map hosted on the panel (HOST: in the app's layout
 * robertn_fullview/whole, at its size, with mask_mode 1 and mask_feather 52,
 * and the turn card's place) under them, the host ended before they hide;
 * the speed as the stock speedometer reads it; back to BMW's window for each
 * of: BMW's route guiding, the phone's map not
 * shown (after MAP_LOST_MS, and not back before MAP_BACK_MS), no status
 * from waze-on-cluster, no speed for STALE_MS, the masked host refused
 * (until the next hello), the connection lost (a service without host_mask
 * after it: not hosted again); a standstill (no change to tell) kept by the
 * polled reads; the BMW font tried at the fullview tool's copy, patchd's,
 * then BMW's own, again every FONT_RETRY_MS; a glyph that would draw a box
 * (oddGlyph) left out of the pages' fonts, logged, and the digits without a
 * font; each font logged once with its glyphs and atlas; the setting off:
 * unhosted and closed, kept off; the line under the box for
 * each state, the host's own state included; on a TrueType font of this
 * machine: the pages' label and value fonts in every language inside their
 * atlases and cluster-render's limits, each page's lines inside their
 * layers.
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
        this.hostMask = true;
        this.hostLayout = true;
        this.texts = true;
        this.refs = 1;
        this.layers = new Map();
        this.hosts = new Map();
        this.sent = [];          /* host, unhost, show and hide, in order */
        this.connected = 0;
        this.closed = 0;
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
        if (l.visible !== o.visible) this.sent.push(o.visible ? 'show' : 'hide');
        l.visible = o.visible;
    }
    host(into, o) {
        this.sent.push('host');
        /* as the client sends it: the mask only to a service whose hello has host_mask */
        const m = Object.assign({ into }, o);
        if (!this.hostMask) { delete m.mask_mode; delete m.mask_feather; }
        this.hosts.set(o.target, m);
        return true;
    }
    unhost(t) { this.sent.push('unhost'); this.hosts.delete(t); }
    drop(r) { this.layers.delete(r); }
    hello(flags) { Object.assign(this, flags || {}); this.ready = true; this.emit('ready'); }
    lost() { this.ready = false; this.emit('disconnected'); }
    texts_() { return [...this.layers.values()].filter((l) => l.kind === 'text'); }
    effects() { return [...this.layers.entries()].filter(([, l]) => l.kind === 'effect'); }
    shownCount() { return [...this.layers.values()].filter((l) => (l.kind === 'text' || l.kind === 'effect') && l.visible).length; }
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
    const log = { info: (m) => r.logs.push('info: ' + m), warn: (m) => r.logs.push('warn: ' + m) };
    FakeCr.last = null;
    r.view = new fv.FullView({
        log, someipBuilders: r.someip, ClusterRender: FakeCr, text, ttf: fakeTtf,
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

/* On the whole cluster: cluster-render connected, a speed read. */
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
    eq(fv.HOST, { target: 'map', x: 144, y: 76, w: 1632, h: 540, layout: 'robertn_fullview/whole',
        mask_mode: 1, mask_feather: 52, card_x: 960, card_top: 140, card_w: 520, card_bottom: 556 },
        'the host: the map in the app\'s layout over the panel\'s middle, faded by cluster-render along the dials (feather 52), the turn card centred');
    eq([fv.LAYOUT, fv.HOST.w, fv.HOST.h, 'src_w' in fv.HOST], [{ name: 'whole', w: 1632, h: 540 }, 1632, 540, false],
        'the layout at the size of its place: the map drawn one to one, the whole of it');
    const card = fv.CARD;
    ok(card.card_x - card.card_w / 2 >= fv.HOST.x && card.card_x + card.card_w / 2 <= fv.HOST.x + fv.HOST.w &&
        card.card_top >= fv.HOST.y && card.card_bottom <= fv.HOST.y + fv.HOST.h && card.card_top < card.card_bottom,
        'the turn card\'s place inside the host\'s rect (cluster-render refuses one outside)');
    let cardWhole = true;
    for (let x = card.card_x - card.card_w / 2; x < card.card_x + card.card_w / 2; x += 2)
        [card.card_top, card.card_bottom - 1].forEach((y) => { if (mask.maskAlpha(x + 0.5, y + 0.5) < 1) cardWhole = false; });
    ok(cardWhole, 'and where the mask leaves the map whole, so the card is not drawn over the dials');
    ok(fv.KEEP_OUT.every((k) => k.x + k.w <= card.card_x - card.card_w / 2 || k.x >= card.card_x + card.card_w / 2),
        'clear of the speed and the on-board computer\'s pages');
    eq(mask.FEATHER, 52, 'the feather mask.js\'s curve is drawn at');
    eq([fv.SETTING_FILE.indexOf('/var/opt/public/oap/oap_'), /\/data\/fullview\.json$/.test(fv.SETTING_FILE)], [0, true],
        'the setting kept in the app\'s data folder');
    eq([fv.STATE_FILE, fv.WAZE_STATUS], ['/var/opt/waze-on-cluster/map.state.conf', '/run/waze-on-cluster/status.json'],
        'Maps on cluster\'s map settings and waze-on-cluster\'s status');

    /* ---- on by default ---- */
    let r = rig();
    eq(r.view.setting(), true, 'no setting kept: on');
    r.view.start();
    ok(FakeCr.last && FakeCr.last.connected === 1 && FakeCr.last.app === 'robertn_fullview', 'on: connected to cluster-render as the app');
    await r.flush();
    eq(r.proxyFor, ['de.bmw.infotainment.vehicle.Vehicle2', '1'], 'the speed from Vehicle2');
    eq([r.code(), r.line()], ['render', 'Waiting for Cluster renderer'], 'not connected yet: the line says so');
    r.view.stop();
    eq(FakeCr.last.closed, 1, 'stopped: closed');

    /* ---- kept off ---- */
    r = rig({ [SETTING]: '{"on":false}\n' });
    r.view.start();
    eq([r.view.setting(), FakeCr.last, r.line()], [false, null, 'Off'], 'kept off: nothing connected, Off');
    eq(rig({ [SETTING]: 'not json' }).view.setting(), true, 'a setting that does not read: on');

    /* ---- the map off on the cluster ---- */
    r = rig({ [STATE]: 'cluster = 0\nhud = 1\n' });
    r.view.start();
    eq([FakeCr.last, r.code(), r.line()], [null, 'cluster', 'Cluster map: Off'], 'the map off on the cluster: not connected, says so');
    r = rig({ [STATE]: undefined });
    r.view.start();
    ok(FakeCr.last, 'no map settings saved: the map on the cluster (the default)');

    /* ---- on ---- */
    r = rig();
    r.view.start();
    await r.flush();
    let cr = FakeCr.last;
    r.send(50);
    cr.hello({ hostMask: false });
    eq([r.code(), r.line(), cr.hosts.size, cr.sent], ['old', 'Update Cluster renderer', 0, []],
        'no host_mask: an older cluster-render, which would draw the map unmasked: nothing shown or hosted');
    cr.hello({ hostMask: true, texts: false });
    eq(r.code(), 'old', 'no text: the same');
    cr.hello({ texts: true, hostLayers: false });
    eq(r.code(), 'old', 'no host_layers: the same');
    cr.hello({ hostLayers: true, hostLayout: false });
    eq([r.code(), cr.hosts.size], ['old', 0], 'no host_layout (a cluster-render before 0.10.0): the map would be BMW\'s, stretched: the same');
    r.now += fv.STALE_MS + 1;
    cr.hello({ hostLayout: true });
    eq([r.code(), r.line()], ['speed', 'No speed from the car'], 'all four, no fresh speed: BMW\'s window');
    eq([cr.hosts.size, cr.texts_().length, cr.effects().length], [0, 0, 0], 'nothing hosted, no text made, and no effect layer');
    let changes = 0;
    r.view.on('change', () => { changes++; });
    r.send(50);
    ok(changes >= 1 && r.code() === '', 'a speed: shown, told');
    eq(cr.shownCount(), 4, 'the speed, the unit and their shadows shown');
    eq(cr.effects().length, 0, 'no mask layer of the app\'s: cluster-render masks the map as it draws it');
    const h = cr.hosts.get('map');
    eq(h, Object.assign({ into: 'panel' }, fv.HOST), 'the map hosted on the panel, at HOST');
    eq([h.layout, h.mask_mode, h.mask_feather], ['robertn_fullview/whole', 1, 52],
        'in the app\'s layout, with its mask: faded out along the dials by cluster-render');
    eq(cr.sent, ['show', 'show', 'show', 'show', 'host'], 'hosted once its layers (the host\'s anchor) are shown');
    eq(r.line(), 'Waiting: \u2014', 'hosted, cluster-render not heard yet');
    cr.emit('hosting', 'map', { state: 'waiting', reason: 'panel is not on screen (off)' });
    eq(r.line(), 'Waiting: panel is not on screen (off)', 'a waiting host: cluster-render\'s reason');
    cr.emit('hosting', 'hud', { state: 'live' });
    eq(r.view.status().hosting.state, 'waiting', 'another target\'s host: not this one');
    cr.emit('hosting', 'map', { state: 'live' });
    eq(r.line(), 'On the whole cluster', 'live: on the whole cluster');
    /* the stack: every layer of the app's over the host's rect, the lowest the anchor the map is drawn under */
    const texts = cr.texts_();
    ok(texts.every((l) => CLASSES.indexOf(l.o.klass) >= 0), 'every layer of a known class');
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
    eq(cr.sent.slice(-5), ['unhost', 'hide', 'hide', 'hide', 'hide'], 'the host ended first, then its anchor hidden');
    eq(r.line(), 'Hidden while BMW navigation guides', 'the line: why');
    await r.flush();
    r.files[STATUS] = wazeStatus('showing');
    r.tick();
    await r.flush();
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount()], [true, true, 4], 'its route done, the map back: on the whole cluster again');

    /* ---- the phone's map not shown: after MAP_LOST_MS, not back before MAP_BACK_MS ---- */
    /* time passes with a fresh speed all along */
    const later = async (ms) => { r.now += ms; r.send(50); r.tick(); await r.flush(); };
    r.files[STATUS] = wazeStatus('idle', { reason: 'no stream' });
    await later(fv.MAP_LOST_MS - 500);
    ok(r.view.status().shown, 'the map gone a moment (a host moves its layer): still on the whole cluster');
    await later(1000);
    eq([r.view.status().shown, cr.hosts.has('map'), r.code(), r.line()], [false, false, 'map', 'Waiting for the phone'],
        'gone for MAP_LOST_MS: BMW\'s window, the line says so');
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
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount()], [true, true, 4], 'the speed back: shown again');
    eq([cr.texts_().length, cr.effects().length], [4, 0], 'the same layers, none made again');

    /* ---- the masked host refused (a renderer that cannot draw the mask) ---- */
    const hosts = cr.sent.filter((s) => s === 'host').length;
    cr.emit('refused', 'layer', 7, 'something else');
    ok(r.view.status().shown && r.view.status().hosted, 'another refusal: nothing to do with the host');
    cr.hosts.delete('map');   /* the service ended it, the client forgot it */
    cr.emit('refused', 'host', 0, 'mask_mode: the renderer cannot draw the mask');
    eq([r.view.status().shown, r.view.status().hosted, cr.shownCount(), r.code(), r.line()],
        [false, false, 0, 'mask', 'Update Cluster renderer'], 'the masked host refused: BMW\'s window, the line says so');
    r.send(50);
    r.tick();
    eq(cr.sent.filter((s) => s === 'host').length, hosts, 'not hosted again on the same connection');
    ok(r.logs.some((l) => /refused host: mask_mode: the renderer cannot draw the mask/.test(l)), 'logged');
    cr.hello({});
    r.send(50);
    eq([r.view.status().shown, cr.hosts.has('map')], [true, true], 'a hello again (another service): hosted again');

    /* ---- the connection lost ---- */
    r = rig();
    cr = await live(r);
    ok(r.view.status().hosted, 'on the whole cluster again');
    cr.lost();
    eq([r.view.status().shown, cr.hosts.has('map'), cr.shownCount(), r.code()], [false, false, 0, 'render'],
        'disconnected: hidden and unhosted, so a reconnect brings back only what is wanted');
    cr.hello({ hostMask: false });
    r.send(50);
    await r.flush();
    eq([r.view.status().hosted, cr.hosts.size, r.code()], [false, 0, 'old'],
        'connected again to a service without host_mask (rolled back): not hosted, nothing replayed');
    cr.hello({ hostMask: true });
    r.send(50);
    await r.flush();
    eq([r.view.status().hosted, cr.hosts.get('map').mask_mode, cr.effects().length], [true, 1, 0],
        'and to one with it: shown, hosted with the mask');

    /* ---- the setting off and on ---- */
    r.view.setSetting(false);
    eq([r.files[SETTING], cr.closed, cr.hosts.has('map')], ['{"on":false}\n', 1, false], 'off: kept, unhosted and closed');
    eq([r.view.status().on, r.line()], [false, 'Off'], 'the line: Off');
    r.view.setSetting(false);
    eq(cr.closed, 1, 'off again: nothing');
    r.view.setSetting(true);
    eq([r.files[SETTING], FakeCr.last !== cr], ['{"on":true}\n', true], 'on: kept, connected anew');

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
    ok(r.logs.some((l) => /info: full view: the speed font: 11 glyphs, line \d+, atlas \d+x\d+/.test(l)) &&
        r.logs.some((l) => /the unit shadow font: 4 glyphs/.test(l)), 'each font logged with its glyphs and atlas');

    /* ---- a glyph that would draw a box ---- */
    const solid = (w, h, left, top) => ({ w, h, left: left || 0, top: top === undefined ? -h : top, advance: w + 2,
        pixels: Buffer.alloc(w * h, 255) });
    const stem = solid(4, 23);
    eq([fv.oddGlyph(solid(18, 23), 32), fv.oddGlyph(solid(200, 40), 32), fv.oddGlyph(solid(10, 10, 0, 120), 32)],
        ['a solid 18x23 box', '200x40 at 0,-40', '10x10 at 0,120'], 'a solid box half the em or more, a bitmap far past the em or the line: odd');
    eq([fv.oddGlyph(stem, 32), fv.oddGlyph(solid(5, 5), 32), fv.oddGlyph(solid(10, 3), 32), fv.oddGlyph({ w: 0, h: 0 }, 32),
        fv.oddGlyph(null, 32)], ['', '', '', '', ''], 'a stem (l), a dot, a dash, a blank: drawn');
    const ringed = Object.assign(solid(18, 23), {});
    for (let y = 5; y < 18; y++) for (let x = 5; x < 13; x++) ringed.pixels[y * 18 + x] = 0;
    eq(fv.oddGlyph(ringed, 32), '', 'a glyph with a hole (0, 8): drawn');
    const boxTtf = Object.assign({}, fakeTtf, {
        glyph(font, ch, px) { return ch === 'W' ? solid(Math.round(px * 0.9), Math.round(px * 0.7)) : fakeTtf.glyph(font, ch, px); }
    });
    const odd = [];
    const sg = fv.speedGlyphs({}, boxTtf, 32, 'kWh', [], odd);
    eq([sg.glyphs.map((g) => g.char), odd], [['k', 'h'], ['W (a solid 29x22 box)']], 'left out of a font, told');
    eq(fv.speedGlyphs({}, boxTtf, 32, 'kWh'), null, 'without a list for them: as a glyph the font lacks');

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
        /* the pages' fonts in every language, as fullview.js makes them: inside
         * their atlases and cluster-render's limits, every line of every page
         * inside its layer */
        const i18n = require(path.join(SRC, 'i18n.js'));
        const bc = require(path.join(SRC, 'bc_widget.js'));
        const LOCALES = require(path.join(SRC, 'locales.js'));
        const big = { statusBordcomputerAverage: { consumptionAverage1BC1: 4094, speedAverage1BC1: 4094, statusUnitOfMeasurementConsumptionBC: 1 },
            statusBordcomputerElectricData: { consumptionAverageElectricBC1: 4094 },
            statusBordcomputerTravelData: { wayPassed: 65534, rideDurationHours: 4094, rideDurationMinutes: 59 },
            statusRangeTankStatus: { range: 4094 }, displayRangeElectricVehicle: { displayRangeElectricVehicle: 4094 },
            statusChargeOfBatteryHybrid: { displayChargingConditionHighVoltageStorage: 100 } };
        const problems = [], wide = [];
        [null].concat(LOCALES.map((l) => l.hmiLanguages[0])).forEach((hmi) => {
            i18n.setHmiLanguage(hmi);
            const lang = i18n.language(), missing = [], odd = [];
            let words = null;
            let lab = fv.speedGlyphs(font, ttf, 24, bc.labelTexts(), missing, odd);
            if (missing.length) {
                words = (w) => w;
                lab = fv.speedGlyphs(font, ttf, 24, bc.labelTexts(words), [], odd);
            }
            const val = fv.speedGlyphs(font, ttf, 32, bc.valueTexts(), [], odd);
            if (odd.length) problems.push(`${lang}: odd glyphs ${odd.join(', ')}`);
            const fonts = {};
            [['label', lab], ['value', val]].forEach(([name, gl]) => [['', gl.glyphs], [' shadow', gl.shadow]].forEach(([k, gs]) => {
                const F = text.Font.fromGlyphs(gl.line, gs);
                fonts[name + k] = F;
                if (F.w > 2048 || F.h > 2048 || F.glyphs.size > 1024) problems.push(`${lang} ${name}${k}: ${F.glyphs.size} glyphs in ${F.w}x${F.h}`);
                F.glyphs.forEach((g, code) => {
                    if (g.x < 1 || g.y < 1 || g.x + g.w + 1 > F.w || g.y + g.h + 1 > F.h)
                        problems.push(`${lang} ${name}${k}: ${String.fromCodePoint(code)} at ${g.x},${g.y} ${g.w}x${g.h} past its ${F.w}x${F.h} atlas`);
                });
            }));
            if (/[0-9]/.test(Array.from(fonts.label.glyphs.keys()).map((c) => String.fromCodePoint(c)).join('')))
                problems.push(`${lang}: digits in the label font`);
            bc.PAGES.forEach((p) => {
                const page = bc.pageOf(p, big, words);
                [[page.title, 'label']].concat(page.rows.reduce((a, row) => a.concat([[row[0], 'label'], [row[1], 'value']]), []))
                    .forEach(([s, which]) => {
                        const F = fonts[which], m = F.measure(s, F.lineHeight, 0);
                        const lacks = Array.from(s).filter((c) => !F.glyphs.has(c.codePointAt(0)));
                        if (m.glyphs > 32 || lacks.length) problems.push(`${lang} ${p}: "${s}": ${m.glyphs} glyphs, lacks "${lacks.join('')}"`);
                        if (m.width > fv.WIDGET.w) wide.push(`${lang} "${s}" ${Math.round(m.width)} px`);
                    });
            });
        });
        i18n.setHmiLanguage('ENGLISCH__UK');
        eq(problems, [], 'the pages\' fonts inside their atlases and cluster-render\'s limits, every line\'s glyphs in its font');
        if (wide.length) console.log(`(lines wider than the pages' ${fv.WIDGET.w} px in ${path.basename(fonts[0])}: ${wide.join('; ')})`);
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
