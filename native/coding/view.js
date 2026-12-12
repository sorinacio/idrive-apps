// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* What the app shows for a module: the simple list's entries that fit it and every USER field, resolved. */
const { fieldValue } = require('./fields.js');

function build(m, layouts, pages, catalog) {
    const features = [];
    (catalog || []).forEach((e) => {
        const lay = layouts.filter((l) => l.id === e.cafd)[0];
        const dg = lay && lay.datagroups.filter((g) => g.cls === 'USER' && g.did === e.did && g.hash === e.hash)[0];
        const f = dg && dg.fields.filter((x) => x.start === e.start && x.end === e.end && x.mask === e.mask)[0];
        if (!f || !pages[e.did]) return;
        const w = e.start === e.end ? 2 : (e.end - e.start + 1) * 2;
        features.push({ id: e.id, title: e.title, note: e.note || null, cafd: lay.cafd, did: e.did, start: e.start, end: e.end, mask: e.mask,
            current: fieldValue(pages[e.did], f), options: e.options.map((o) => ({ hex: ('0000000000000000' + o.value.toString(16).toUpperCase()).slice(-w), label: o.label })) });
    });
    const groups = [];
    layouts.forEach((lay) => lay.datagroups.filter((g) => g.cls === 'USER' && pages[g.did]).forEach((g) => {
        groups.push({ cafd: lay.cafd, did: g.did, group: g.group || null, fields: g.fields.map((f) => ({
            start: f.start, end: f.end, mask: f.mask, name: f.name || null, current: fieldValue(pages[g.did], f),
            options: f.values.map((v) => ({ hex: v.hex, label: v.label || null })) })) });
    }));
    return { features, groups };
}
module.exports = { build };
