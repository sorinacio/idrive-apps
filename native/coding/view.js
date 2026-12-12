// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* What the app shows for a module: the simple list's entries that fit it and every USER field, resolved.
 * A simple list entry is either pinned to one layout (cafd, did, hash, start, end, mask; options by value) or names a BMW
 * (FDL) parameter (param), found in a USER datagroup of any CAFD of a module whose name starts with the entry's module;
 * an option with an FDL value label (fdl) resolves only by that label, one without by its hex. A name on more than one
 * field of the module, or fewer than two options, skips the entry and the view's log says why: no guessing. */
const { fieldValue, withField } = require('./fields.js');

function hx2(n) { return ('0' + n.toString(16).toUpperCase()).slice(-2); }
function widthOf(f) { return f.start === f.end ? 2 : (f.end - f.start + 1) * 2; }
function where(lay, did, f) { return lay.cafd + ' ' + did + ' ' + f.start + '-' + f.end + '/' + hx2(f.mask); }

/* The value as the field holds it (upper case, the field's width, under its mask), or null. */
function fitting(f, hex) {
    if (typeof hex !== 'string' || !/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== widthOf(f)) return null;
    try { withField(Buffer.alloc(f.end + 1), f, hex); } catch (e) { return null; }
    return hex.toUpperCase();
}
/* An option with fdl is the one value of the field with that label, or nothing (never its hex); one without, its hex. */
function optionHex(f, o) {
    if (o.fdl == null) return fitting(f, o.hex);
    const byLabel = f.values.filter((v) => v.label === o.fdl);
    return byLabel.length === 1 ? fitting(f, byLabel[0].hex) : null;
}
function moduleFits(e, m) { return !!(m && m.name && typeof e.module === 'string' && e.module && String(m.name).indexOf(e.module) === 0); }

function feature(e, lay, did, f, pages, options) {
    return { id: e.id, title: e.title, note: e.note || null, category: e.category || null, tested: e.tested !== false,
        safety: e.safety || null, cafd: lay.cafd, did, start: f.start, end: f.end, mask: f.mask, current: fieldValue(pages[did], f), options };
}

function pinned(e, layouts, pages) {
    const lay = layouts.filter((l) => l.id === e.cafd)[0];
    const dg = lay && lay.datagroups.filter((g) => g.cls === 'USER' && g.did === e.did && g.hash === e.hash)[0];
    const f = dg && dg.fields.filter((x) => x.start === e.start && x.end === e.end && x.mask === e.mask)[0];
    if (!f || !pages[e.did]) return null;
    const w = widthOf(f);
    return feature(e, lay, e.did, f, pages, e.options.map((o) => ({ hex: ('0000000000000000' + o.value.toString(16).toUpperCase()).slice(-w), label: o.label })));
}

function byName(e, m, layouts, pages, log) {
    if (!moduleFits(e, m)) return null;
    const found = [];
    layouts.forEach((lay) => lay.datagroups.forEach((g) => {
        if (g.cls === 'USER') g.fields.forEach((f) => { if (f.name === e.param) found.push({ lay, did: g.did, f }); });
    }));
    if (found.length > 1) {
        log.push(e.id + ': ' + e.param + ' is ' + found.length + ' fields (' + found.map((x) => where(x.lay, x.did, x.f)).join(', ') + '), skipped');
        return null;
    }
    const hit = found[0];
    if (!hit || !pages[hit.did]) return null;
    const options = [], seen = {};
    (e.options || []).forEach((o) => {
        const hex = optionHex(hit.f, o);
        if (hex && !seen[hex]) { seen[hex] = true; options.push({ hex, label: o.label }); }
    });
    if (options.length < 2) {
        log.push(e.id + ': ' + e.param + ' (' + where(hit.lay, hit.did, hit.f) + ') resolves ' + options.length + ' option' +
            (options.length === 1 ? '' : 's') + ' of ' + (e.options || []).length + ', skipped');
        return null;
    }
    return feature(e, hit.lay, hit.did, hit.f, pages, options);
}

function build(m, layouts, pages, catalog) {
    const features = [], log = [];
    const ids = {}, fields = {};
    (catalog || []).forEach((e) => {
        const f = e.param ? byName(e, m, layouts, pages, log) : pinned(e, layouts, pages);
        if (!f) return;
        const key = [f.did, f.start, f.end, f.mask].join(':');
        if (ids[f.id] || fields[key]) {   /* one row per id and per field: the first entry stays */
            log.push(e.id + ': ' + (ids[f.id] ? 'the id is shown already' : 'the field is shown already as ' + fields[key]) + ', skipped');
            return;
        }
        ids[f.id] = true;
        fields[key] = f.id;
        features.push(f);
    });
    const groups = [];
    layouts.forEach((lay) => lay.datagroups.filter((g) => g.cls === 'USER' && pages[g.did]).forEach((g) => {
        groups.push({ cafd: lay.cafd, did: g.did, group: g.group || null, fields: g.fields.map((f) => ({
            start: f.start, end: f.end, mask: f.mask, name: f.name || null, current: fieldValue(pages[g.did], f),
            options: f.values.map((v) => ({ hex: v.hex, label: v.label || null })) })) });
    }));
    return { features, groups, log };
}
module.exports = { build };
