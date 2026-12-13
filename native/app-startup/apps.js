// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The Store apps' start types: custom_apps.json, which mgu-deploy writes ({<app id>: {"-appStartType": …, …}}) and the
 * app manager's provisioning fallback reads when it starts. Only "-appStartType" is ever changed, only to autostart or
 * manually, never for a lum app, and only under mgu-deploy's lock. */
const fs = require('fs');
const path = require('path');
const { writeAtomic, readJson } = require('./fsx.js');
const deployLock = require('./deploylock.js');

const START_TYPES = ['autostart', 'lum', 'manually'];
const SWITCHABLE = ['autostart', 'manually'];

function readCustomApps(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
        return { ok: false, error: e.code === 'ENOENT' ? 'no ' + file : 'cannot read ' + file + ': ' + e.message };
    }
    let c;
    try { c = JSON.parse(text); } catch (e) { return { ok: false, error: file + ' is not valid JSON' }; }
    if (!c || typeof c !== 'object' || Array.isArray(c)) return { ok: false, error: file + ' is not an object' };
    return { ok: true, apps: c };
}
function startOf(entry) {
    const t = entry && entry['-appStartType'];
    return START_TYPES.indexOf(t) >= 0 ? t : 'manually';
}
/* Installed apps by package name: their uid (oap_<uid>), version and own start type (mguAppStartType, else manually). */
function appIndex(oap) {
    const out = {};
    let dirs = [];
    try { dirs = fs.readdirSync(oap); } catch (e) { return out; }
    dirs.forEach((d) => {
        const m = /^oap_(\d+)$/.exec(d);
        if (!m) return;
        const pkg = readJson(path.join(oap, d, 'source', 'package.json'));
        if (!pkg || typeof pkg.name !== 'string') return;
        out[pkg.name] = { uid: Number(m[1]), version: typeof pkg.version === 'string' ? pkg.version : null,
            def: START_TYPES.indexOf(pkg.mguAppStartType) >= 0 ? pkg.mguAppStartType : 'manually' };
    });
    return out;
}
/* The settings after a switch: a choice is kept only while it differs from the app's own default. */
function choose(settings, id, type, def) {
    const autostart = Object.assign({}, settings.autostart);
    if (type === def) delete autostart[id]; else autostart[id] = type;
    return Object.assign({}, settings, { autostart });
}
/* The saved choices the file does not carry: [{id, from, to}] in id order. A choice for an app not in the file waits for it. */
function drift(apps, saved) {
    return Object.keys(saved || {}).sort().filter((id) => Object.prototype.hasOwnProperty.call(apps, id) &&
        SWITCHABLE.indexOf(saved[id]) >= 0 && startOf(apps[id]) !== 'lum' && startOf(apps[id]) !== saved[id])
        .map((id) => ({ id, from: startOf(apps[id]), to: saved[id] }));
}
/* changes {<id>: autostart|manually} written under mgu-deploy's lock: read again, one key per app changed, the file
 * written whole as mgu-deploy writes it, its owner and mode kept. */
async function applyStartTypes(p, changes, o) {
    o = o || {};
    const lk = { acquire: o.acquire || deployLock.acquire, release: o.release || deployLock.release };
    const ids = Object.keys(changes || {}).filter((id) => SWITCHABLE.indexOf(changes[id]) >= 0);
    if (!ids.length) return { ok: true, changed: [] };
    if (!(await lk.acquire(p.deployLock, o.lockOpts))) return { ok: false, error: 'mgu-deploy is busy; try again' };
    try {
        const r = readCustomApps(p.customApps);
        if (!r.ok) return r;
        const changed = ids.filter((id) => Object.prototype.hasOwnProperty.call(r.apps, id) &&
            startOf(r.apps[id]) !== 'lum' && startOf(r.apps[id]) !== changes[id]).sort();
        if (!changed.length) return { ok: true, changed: [] };
        changed.forEach((id) => {
            const e = Object.assign({}, r.apps[id]);
            e['-appStartType'] = changes[id];
            r.apps[id] = e;
        });
        const st = fs.statSync(p.customApps);
        writeAtomic(p.customApps, JSON.stringify(r.apps, null, 2) + '\n', { mode: st.mode & 0o7777, uid: st.uid, gid: st.gid });
        return { ok: true, changed };
    } finally {
        lk.release(p.deployLock, o.lockOpts);
    }
}
module.exports = { START_TYPES, SWITCHABLE, readCustomApps, startOf, appIndex, choose, drift, applyStartTypes };
