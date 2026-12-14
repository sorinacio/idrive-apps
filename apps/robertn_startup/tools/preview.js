// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * App startup's pages as PNGs, as the car draws them where the kit runs the screen (<shot>-kit.png) and on the
 * software path (<shot>-software.png):
 *   node tools/kit_stage.js apps/robertn_startup && node apps/robertn_startup/tools/preview.js <outDir>
 */
const fs = require('fs');
const path = require('path');
const { previewer } = require('../../../tools/kit_preview.js');
const { SHOTS } = require('./shots.js');

const JS = path.join(__dirname, '..', 'package', 'javascript');
const P = previewer(JS);
const G = require(path.join(JS, 'kit', 'gauges.js'));
const { Pages } = require(path.join(JS, 'page.js'));
const { Model } = require(path.join(JS, 'model.js'));
const views = require(path.join(JS, 'views.js'));

const out = path.resolve(process.argv[2] || 'preview');
fs.mkdirSync(out, { recursive: true });
const noop = () => {};
const ACT = { tab: noop, toggle: noop, confirmOff: noop, cancel: noop, pick: noop, memory: noop, memoryDefault: noop };
SHOTS.forEach((s) => [true, false].forEach((own) => {
    let n = 0;
    const m = new Model({ now: () => 1000, newId: () => 'id' + (++n) });
    if (s.setup) s.setup(m, s.status);
    const pages = new Pages(G);
    const r = P.render((cv, t) => { const pg = pages.frame(cv, t); views.draw(pg, t, m.view(s.status), ACT); pages.done(pg); return pg; }, { own });
    const file = path.join(out, s.name + (own ? '-kit' : '-software') + '.png');
    fs.writeFileSync(file, r.png);
    console.log(file);
}));
