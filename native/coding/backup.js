// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* backups/<VIN>/<addr>-<module>/<UTC>-<kind>.json (0600) and backups/index.json (0644) for the app. */
const fs = require('fs');
const path = require('path');
const { mkdirp, writeJson, readJson, hex2, stamp } = require('./fsx.js');

const KEEP_PRE_WRITE = 50;

function make(m, layouts, pages, cps, kind, now) {
    return {
        schema: 1, kind, vin: m.vin, addr: m.addr, name: m.name || null, btld: m.btld, svk: m.svkHex || null,
        cps: cps ? cps.toString('hex') : null, read_utc: now.toISOString(),
        cafds: layouts.map((lay) => {
            const pg = {};
            lay.datagroups.forEach((g) => { pg[g.did] = pages[g.did].toString('hex'); });
            return { cafd: lay.cafd, id: lay.id, version: lay.version, pages: pg };
        })
    };
}
function safe(x) { return String(x).replace(/[^A-Za-z0-9_-]/g, '_'); }
function moduleDir(p, vin, addr, name) { return path.join(p.backups, safe(vin), hex2(addr) + '-' + safe(name || 'MODULE')); }
function filesOf(dir) { return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.json$/.test(f)).sort() : []; }

function list(p) {
    const out = [];
    if (!fs.existsSync(p.backups)) return out;
    fs.readdirSync(p.backups).forEach((vin) => {
        const vdir = path.join(p.backups, vin);
        if (!fs.statSync(vdir).isDirectory()) return;
        fs.readdirSync(vdir).forEach((md) => {
            filesOf(path.join(vdir, md)).reverse().forEach((f) => {
                const b = readJson(path.join(vdir, md, f));
                if (!b) return;
                out.push({ file: path.join(vin, md, f).replace(/\\/g, '/'), vin, addr: b.addr, name: b.name, kind: b.kind,
                    read_utc: b.read_utc, cafds: b.cafds.map((c) => c.cafd) });
            });
        });
    });
    return out.sort((a, b) => (a.addr - b.addr) || (a.read_utc < b.read_utc ? 1 : -1));
}
function writeIndex(p) { writeJson(path.join(p.backups, 'index.json'), { backups: list(p) }, 0o644); }
function baselineOf(p, vin, addr) {
    const vdir = path.join(p.backups, safe(vin));
    if (!fs.existsSync(vdir)) return null;
    const prefix = hex2(addr) + '-';
    const dirs = fs.readdirSync(vdir).filter((d) => d.indexOf(prefix) === 0).sort();
    for (let i = 0; i < dirs.length; i++) {
        const hit = filesOf(path.join(vdir, dirs[i])).filter((f) => /-baseline(-\d+)?\.json$/.test(f))[0];
        if (hit) return path.join(safe(vin), dirs[i], hit).replace(/\\/g, '/');
    }
    return null;
}
/* o.keep: a backup (relative path) the pruning of pre-write backups never deletes, e.g. the one being restored. */
function save(p, b, now, o) {
    const dir = moduleDir(p, b.vin, b.addr, b.name);
    const keep = o && o.keep ? path.resolve(p.backups, String(o.keep)) : null;
    mkdirp(dir);
    if (b.kind === 'baseline') {
        const existing = baselineOf(p, b.vin, b.addr);
        if (existing) return existing;
    }
    const base = stamp(now) + '-' + b.kind;
    let name = base + '.json';
    for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = base + '-' + n + '.json';
    writeJson(path.join(dir, name), b, 0o600);
    if (b.kind === 'pre-write') {
        const pre = filesOf(dir).filter((f) => /-pre-write(-\d+)?\.json$/.test(f) && path.resolve(dir, f) !== keep);
        pre.slice(0, Math.max(0, pre.length - KEEP_PRE_WRITE)).forEach((f) => fs.unlinkSync(path.join(dir, f)));
    }
    writeIndex(p);
    return path.relative(p.backups, path.join(dir, name)).replace(/\\/g, '/');
}
function load(p, rel) {
    const b = readJson(path.join(p.backups, rel));
    if (!b) throw new Error('backup not found: ' + rel);
    return b;
}
function pagesOf(b) {
    const out = {};
    b.cafds.forEach((c) => Object.keys(c.pages).forEach((d) => { out[d] = Buffer.from(c.pages[d], 'hex'); }));
    return out;
}
module.exports = { make, save, load, list, pagesOf, baselineOf, writeIndex, KEEP_PRE_WRITE };
