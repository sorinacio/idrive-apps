// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Runs the app's entry module (mgu-app.json's first, src/robertn_fullview.js)
 * against a fake SDK and HMI built from the shipped uiDescription.json, a
 * fake patchd on a real socket, cluster-render absent, and its files in a
 * temporary folder: the app as the head unit starts it, page and all.
 *
 *   node tools/test_page.js
 *
 * Covers: the page (the box and the line, as application.xml and
 * uiDescription.json have them); started, the setting on by default: the
 * box ticked, the line waiting for Cluster renderer, the map size asked of
 * patchd (BMW's 1088x480 and the safe area, as the app); the box pressed:
 * off, kept (the data folder made, it was not there), the line Off, the
 * map size given back; the BC button held
 * (the turn-signal stalk's Light fields): on again, kept, asked again, with
 * the page closed too; the BC button clicked: the setting unchanged; the
 * display language: the page in German, English again.
 */
const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const HERE = path.join(__dirname, '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(HERE, 'mgu-app.json'), 'utf8'));
const PKG = path.join(HERE, MANIFEST.tree);
const UI_DIR = path.join(PKG, 'rhmiData', 'uiDescriptions', 'ID7');
const UI = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'uiDescription.json'), 'utf8'));
const XML = fs.readFileSync(path.join(UI_DIR, 'application.xml'), 'utf8');
const APP_JSON = JSON.parse(fs.readFileSync(path.join(PKG, 'rhmiData', 'application.json'), 'utf8'));
const fv = require(path.join(HERE, 'src', 'fullview.js'));
const bc = require(path.join(HERE, 'src', 'bc_widget.js'));
const { PATCH_PATH } = require(path.join(HERE, 'src', 'map_size_hold.js'));

let checks = 0;
const ok = (cond, msg) => { checks++; assert(cond, msg); };
const eq = (got, want, msg) => { checks++; assert.deepStrictEqual(got, want, msg); };

/* ---- the app's files and sockets, here ---- */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-page-'));
const pipe = (name) => (process.platform === 'win32' ? `\\\\.\\pipe\\${name}-${process.pid}` : path.join(TMP, `${name}.sock`));
const PATCH_SOCK = pipe('patch');
const RENDER_SOCK = pipe('render-absent');
const FILES = {
    [fv.SETTING_FILE]: path.join(TMP, 'fullview.json'),
    [fv.SETTING_FILE + '.tmp']: path.join(TMP, 'fullview.json.tmp'),
    [bc.STATE_FILE]: path.join(TMP, 'bc_widget.json'),
    [bc.STATE_FILE + '.tmp']: path.join(TMP, 'bc_widget.json.tmp'),
    [fv.STATE_FILE]: path.join(TMP, 'map.state.conf'),
    [fv.WAZE_STATUS]: path.join(TMP, 'status.json'),
    [path.dirname(fv.SETTING_FILE)]: path.join(TMP, 'data')
};
FILES[fv.SETTING_FILE] = path.join(TMP, 'data', 'fullview.json');
FILES[fv.SETTING_FILE + '.tmp'] = path.join(TMP, 'data', 'fullview.json.tmp');
FILES[bc.STATE_FILE] = path.join(TMP, 'data', 'bc_widget.json');
FILES[bc.STATE_FILE + '.tmp'] = path.join(TMP, 'data', 'bc_widget.json.tmp');
fs.writeFileSync(FILES[fv.STATE_FILE], 'cluster = 1\n');
fs.writeFileSync(FILES[fv.WAZE_STATUS], '{"ev":"status","state":"showing","cluster":1}\n');
const at = (p) => FILES[p] || p;
['readFileSync', 'writeFileSync', 'existsSync', 'mkdirSync'].forEach((fn) => {
    const real = fs[fn];
    fs[fn] = (p, ...rest) => real.call(fs, at(p), ...rest);
});
const realRename = fs.renameSync;
fs.renameSync = (a, b) => realRename.call(fs, at(a), at(b));
const realConnect = net.connect;
net.connect = (p, ...rest) => realConnect.call(net, p === PATCH_PATH ? PATCH_SOCK : p === '/dev/shm/cluster-render/render.sock' ? RENDER_SOCK : p, ...rest);

/* ---- a fake patchd: the map-size lines it gets, by connection ---- */
const patchd = { lines: [], open: 0, conns: [] };
const patchServer = net.createServer((sock) => {
    patchd.open++;
    patchd.conns.push(sock);
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
        buf += d;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
            const msg = JSON.parse(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
            patchd.lines.push(msg);
            sock.write(JSON.stringify({ ev: 'map-size-reply', ok: true, in_effect: msg.w !== null,
                map_size: { size: '1088x480', owner: msg.w !== null ? msg.owner : null } }) + '\n');
        }
    });
    sock.on('error', () => {});
    sock.on('close', () => { patchd.open--; });
});

/* ---- fake HMI, from the shipped uiDescription ---- */
class FakeComponent extends EventEmitter {
    constructor(id, desc) {
        super();
        this.id = Number(id);
        this.desc = desc;
        this.text = null;
        this.selected = null;
    }
    getId() { return this.id; }
    setValue(row, cell, value) {
        if (cell === 'eParam_RowSelected') this.selected = value;
        else this.text = value;
        return Promise.resolve();
    }
    setVisible() { return Promise.resolve(); }
    updateResources() { return Promise.resolve(); }
    /* a press, as the HMI makes it: a checkbox ticks or unticks itself first */
    press() {
        if (this.desc.type === 'checkBox') this.selected = !this.selected;
        this.emit('action');
    }
}
const byName = {};
Object.entries(UI.containers).forEach(([cid, cont]) => {
    byName[cont.name] = new FakeComponent(cid, cont);
    Object.entries(cont.components).forEach(([id, desc]) => { byName[desc.name] = new FakeComponent(id, desc); });
});
const rhmi = new EventEmitter();
rhmi.getByName = (name) => byName[name] || null;
rhmi.mapEntryState = () => Promise.resolve();
rhmi.openEntryState = () => Promise.resolve();

/* ---- fake SDK ---- */
const logs = [];
const logger = {};
['error', 'warn', 'info', 'verbose', 'debug'].forEach((level) => { logger[level] = (msg) => logs.push(`${level}: ${msg}`); });
class OnlineApp extends EventEmitter {
    constructor() {
        super();
        this._packageJson = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'));
        this.appDescription = APP_JSON;
        this.rhmiApplication = rhmi;
        this.startReason = 'ENTRY_POINT';
        this._initialized = false;
        const description = APP_JSON.application.entryPoints[0];
        this._entryPoints = [{ getDescription: () => description, init: () => Promise.resolve(), setAvailability: () => Promise.resolve() }];
    }
    start() { setImmediate(() => this.emit('initialized')); return Promise.resolve(); }
    getAppId() { return 'robertn_fullview'; }
    getEntryPoints() { return this._entryPoints; }
    getLastExecutedEntryPointUuid() { return null; }
    initialized() { this._initialized = true; this._appStatusService = {}; return Promise.resolve(); }
    registerActive() { return Promise.resolve(); }
    registerInactive() { return Promise.resolve(); }
    registerHmiVisible() { return Promise.resolve(); }
    unregisterHmiVisible() { return Promise.resolve(); }
    destroyBundles() { return Promise.resolve(); }
}
/* each interface's fields, subscribable; the HMI's display language */
const subs = {};
const built = [];
const field = (name, value) => ({
    subscribe: (cb) => { subs[name] = cb; return Promise.resolve(); },
    getValue: () => (value === undefined ? Promise.reject(new Error('none')) : Promise.resolve(value))
});
const FIELDS = {
    'de.bmw.infotainment.hmi.hmicontext.HMIContext': { currentDisplayLanguage: 'ENGLISCH__UK' },
    'de.bmw.infotainment.vehicle.Vehicle2': { statusCarSpeed2: undefined },
    'de.bmw.body.Light': { IndicatorSteeringColumn: undefined, IndicatorSteeringColumnComplete: undefined },
    'de.bmw.infotainment.KombiIF': { statusBordcomputerAverage: undefined, statusRangeTankStatus: undefined },
    'de.bmw.infotainment.drivingexcitement.Efficiencytainment2': { statusChargeOfBatteryHybrid: undefined }
};
const someipBuilders = {
    buildTypedProxy: (iface, instance) => {
        built.push(`${iface} ${instance}`);
        const p = { init: () => Promise.resolve(), waitUntilAvailable: () => Promise.resolve() };
        Object.keys(FIELDS[iface] || {}).forEach((f) => { p[f] = field(f, FIELDS[iface][f]); });
        return Promise.resolve(p);
    }
};
const FAKE_MODULES = {
    'oap-sdk/src/core/OnlineApp.js': OnlineApp,
    'oap-sdk/src/someip/someipBuilders': someipBuilders,
    'oap-sdk/src/logging/logging': { getSDKLogger: () => logger }
};

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
function until(what, check, ms) {
    const deadline = Date.now() + (ms || 3000);
    return new Promise((resolve, reject) => {
        const poll = () => {
            if (check()) resolve();
            else if (Date.now() > deadline) reject(new Error(`timed out waiting for ${what}`));
            else setTimeout(poll, 10);
        };
        poll();
    });
}
const stalk = (bits) => ({ operationColumnStalks: bits, statusPushButtonMainBeamAssistant: 'KEINE_BETAETIGUNG' });
const box = byName.fvOn, line = byName.fvStatus;
const kept = () => JSON.parse(fs.readFileSync(FILES[fv.SETTING_FILE], 'utf8'));
const asks = () => patchd.lines.filter((m) => m.cmd === 'map-size');

async function main() {
    /* ---- the page as shipped ---- */
    const state = UI.containers['1'];
    eq(state.name, 'ST_OnlineApps_FullView', 'the page');
    eq(Object.values(state.components).map((c) => `${c.type} ${c.name}`), ['title fvTitle', 'checkBox fvOn', 'label fvStatus'],
        'its title, the box and the line');
    eq(Object.keys(state.components).filter((id) => XML.indexOf(`component id="${id}"`) < 0), [], 'application.xml has each of them');
    eq(state.components['10'].rows[0].Text.value, APP_JSON.application.entryPoints[0].textId, 'the title is the tile\'s name');

    await new Promise((res) => patchServer.listen(PATCH_SOCK, res));
    const Module = require('module');
    const load = Module._load;
    Module._load = function (request, parent, isMain) {
        return FAKE_MODULES[request] || load.call(this, request, parent, isMain);
    };
    require(path.join(HERE, MANIFEST.modules[0]));

    /* ---- started: on by default ---- */
    await until('the page drawn', () => box.text !== null && line.text);
    eq([box.text, box.selected], ['Map on the whole cluster', true], 'the box: ticked (on once installed)');
    eq(line.text, 'Waiting for Cluster renderer', 'the line: cluster-render not there');
    await until('the map size asked for', () => asks().length === 1);
    eq(asks()[0], { cmd: 'map-size', w: 1088, h: 480, safe: '476x278+306+94', owner: 'robertn_fullview' },
        'the map size asked of patchd: BMW\'s size, the safe area the driver sees whole');
    eq(patchd.open, 1, 'and held on an open connection');
    ok(['de.bmw.infotainment.vehicle.Vehicle2 1', 'de.bmw.body.Light 1', 'de.bmw.infotainment.KombiIF 1',
        'de.bmw.infotainment.drivingexcitement.Efficiencytainment2 1', 'de.bmw.infotainment.hmi.hmicontext.HMIContext HMI_CID']
        .every((p) => built.indexOf(p) >= 0), `the speed, the stalk, the on-board computer and the language asked for (${built.join(', ')})`);

    /* ---- the box: off ---- */
    box.press();
    await until('off', () => line.text === 'Off');
    eq([box.selected, kept()], [false, { on: false }], 'pressed: unticked, kept off');
    await until('given back', () => patchd.open === 0);
    eq(asks().slice(-1)[0], { cmd: 'map-size', w: null }, 'the map size given back');

    /* ---- the BC button: held turns it on, clicked does nothing ---- */
    await until('the stalk subscribed', () => !!subs.IndicatorSteeringColumn);
    rhmi.emit('applicationStackChanged', { OTHER_APP: {} });
    byName.ST_OnlineApps_FullView.emit('visible', { visible: false });
    subs.IndicatorSteeringColumn(stalk(0));
    subs.IndicatorSteeringColumn(stalk(0x40));
    await sleep(200);
    subs.IndicatorSteeringColumn(stalk(0));
    await sleep(100);
    eq(kept(), { on: false }, 'a click: the setting as it was');
    subs.IndicatorSteeringColumn(stalk(0x40));
    await until('held', () => kept().on === true, bc.LONG_MS + 1500);
    subs.IndicatorSteeringColumn(stalk(0));
    eq([box.selected, line.text], [true, 'Waiting for Cluster renderer'], 'held, the page closed: on again, the box ticked');
    await until('asked again', () => asks().length === 3 && patchd.open === 1);
    eq(asks()[2].w, 1088, 'the map size asked for again');

    /* ---- the display language ---- */
    subs.currentDisplayLanguage('DEUTSCH');
    eq([box.text, line.text], ['Karte über das ganze Kombi', 'Warten auf Cluster renderer'], 'German');
    subs.currentDisplayLanguage('ENGLISCH__UK');
    eq(box.text, 'Map on the whole cluster', 'English again');
    ok(!logs.some((l) => /^error/.test(l)), `no errors logged:\n${logs.filter((l) => /^error/.test(l)).join('\n')}`);

    console.log(`test_page: ${checks} checks passed`);
    patchd.conns.forEach((s) => s.destroy());
    patchServer.close();
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(0);
}

main().catch((e) => {
    console.error('FAIL', e);
    console.error(logs.slice(-30).join('\n'));
    process.exit(1);
});
