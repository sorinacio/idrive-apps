// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Checks src/mask.js: the curve along the KOMBI4 dials that cluster-render
 * fades the hosted map out by (the host's mask_mode 1), in JavaScript, and
 * the safe area of the app's map layout.
 *
 *   node tools/test_mask.js
 *
 * Covers: no effect layer of the app's (cluster-render masks the map as it
 * draws it); the curve the same as cluster-render's own mask_alpha() (its
 * GLSL in native/cluster-render/src/video_layer.cpp, run as JavaScript) all
 * over the host's rect at the host's feather; the curve (whole between the
 * dials, 0 at the dials' rings, the corners and outside the host's rect,
 * falling outward on every row); the safe area (inside the layout and the
 * part of the map the mask leaves whole, clear of the readouts, even); the
 * layout file package/cluster-map-layouts.json: the layout HOST names, at
 * its size, with that safe area, taken by Maps on cluster's own check
 * (native/waze-on-cluster/patch/layouts.js parseFile).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const mask = require(path.join(SRC, 'mask.js'));
const fv = require(path.join(SRC, 'fullview.js'));

let checks = 0;
const ok = (cond, msg) => { checks++; assert(cond, msg); };
const eq = (got, want, msg) => { checks++; assert.deepStrictEqual(got, want, msg); };

/* ---- no layer of the app's: cluster-render masks the map ---- */
ok(mask.MASK === undefined && mask.MASK_FS === undefined, 'no effect layer: one drawn over the map would black out BMW\'s gauges');
eq([fv.HOST.mask_mode, fv.HOST.mask_feather, mask.FEATHER], [1, 52, 52], 'the host asks cluster-render for the mask, feather 52');

/* ---- the curve is cluster-render's: its GLSL run as JavaScript ---- */
const vl = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'native', 'cluster-render', 'src', 'video_layer.cpp'), 'utf8');
const glsl = /kMaskAlpha = R"\(([\s\S]*?)\)";/.exec(vl);
ok(glsl, 'cluster-render\'s mask_alpha() found');
const asJs = glsl[1]
    .replace(/^uniform [^;]*;\n/gm, '')
    .replace(/^float (\w+)\(([^)]*)\) \{/gm, (m, name, args) => `function ${name}(${args.replace(/\bfloat /g, '')}) {`)
    .replace(/\bfloat (\w+)/g, 'let $1');
/* GLSL's built-ins as JavaScript */
const service = new Function('clamp', 'mix', 'smoothstep', 'abs', 'u_mask', 'u_mask_sz', 'v_uv',
    `${asJs}\nreturn mask_alpha();`).bind(null,
    (v, lo, hi) => Math.min(hi, Math.max(lo, v)), (a, b, t) => a * (1 - t) + b * t,
    (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); }, Math.abs);
const H0 = fv.HOST;
/* panel pixel (x, y) of the host's rect as the hosted map's quad there draws it */
const drawn = (x, y) => service({ x: H0.mask_mode, y: H0.mask_feather, z: H0.x, w: H0.y }, { x: H0.w, y: H0.h },
    { x: (x - H0.x) / H0.w, y: (y - H0.y) / H0.h });
let worst = 0, sampled = 0;
for (let y = H0.y + 0.5; y < H0.y + H0.h; y += 3)
    for (let x = H0.x + 0.5; x < H0.x + H0.w; x += 3) {
        worst = Math.max(worst, Math.abs(drawn(x, y) - mask.maskAlpha(x, y)));
        sampled++;
    }
ok(sampled > 90000 && worst < 1e-9, `maskAlpha() is cluster-render's mask_alpha() all over the host's rect (${sampled} pixels, off by ${worst} at most)`);

/* ---- the curve ---- */
const a = mask.maskAlpha;
eq([a(960, 360), a(700, 300), a(1220, 450)], [1, 1, 1], 'whole between the dials');
eq([a(150, 360), a(1770, 360), a(960, 80), a(960, 612), a(200, 120), a(1720, 600)], [0, 0, 0, 0, 0, 0],
    'none at the dials\' rings, the top, the bottom strip and the corners');
eq([a(100, 360), a(1800, 360), a(960, 50), a(960, 700), a(0, 0), a(1919, 719)], [0, 0, 0, 0, 0, 0], 'none outside the host\'s rect');
ok(a(960, 100) > 0 && a(960, 100) < 1, 'a fade between (the top)');
let rising = 0;
for (let y = 60; y <= 660; y += 6) {
    let last = 2;
    for (let x = 960; x <= 1920; x += 2) {
        const v = a(x, y);
        if (v > last + 1e-9) rising++;
        last = v;
    }
}
eq(rising, 0, 'on every row it only falls going out from the middle');
eq([0, 1, 2].map((i) => a(960 - 300 * i, 300 + 10 * i)), [0, 1, 2].map((i) => a(960 + 300 * i, 300 + 10 * i)), 'the same both sides');
eq(a(500, 200), 1, 'inside the inner rect: whole (the early return)');
const mid = mask.wholeHalfWidth(359);
ok(mid > 740 && mid < 808, `the middle row: whole out to ${mid} px each side, inside the rings (808)`);
ok(mask.wholeHalfWidth(130) < mask.wholeHalfWidth(250) && mask.wholeHalfWidth(570) < mask.wholeHalfWidth(450),
    'narrower towards the top and the bottom, as the dials curve');

/* ---- the safe area ---- */
const H = fv.HOST, L = fv.LAYOUT;
const s = fv.layoutSafe();
ok(s && s.w % 2 === 0 && s.h % 2 === 0 && s.x % 2 === 0 && s.y % 2 === 0, `even numbers: ${s && s.text}`);
ok(s.w >= 8 && s.h >= 16 && s.x + s.w <= L.w && s.y + s.h <= L.h, `inside the layout (8x16 at least, in the ${L.w}x${L.h} map)`);
/* the layout is drawn one to one in the host's rect */
const toPanel = (mx, my) => [H.x + mx, H.y + my];
const [l, top] = toPanel(s.x, s.y), [r, bottom] = toPanel(s.x + s.w, s.y + s.h);
/* every panel pixel it covers (its centre inside) */
let notWhole = 0;
for (let py = Math.floor(top); py < bottom; py++)
    for (let px = Math.floor(l); px < r; px++)
        if (px + 0.5 >= l && px + 0.5 <= r && py + 0.5 >= top && py + 0.5 <= bottom && a(px + 0.5, py + 0.5) < 1) notWhole++;
eq(notWhole, 0, 'the map whole all over it');
ok(fv.KEEP_OUT.every((k) => r <= k.x || l >= k.x + k.w || bottom <= k.y || top >= k.y + k.h), 'clear of the speed, its unit and the pages');
ok(Math.abs((l + r) / 2 - 960) <= 2, 'centred between the dials');
eq(s.text, '716x416+458+66', 'the safe area: 716x416 at 458,66 of the 1632x540 map');
/* without the readouts: wider, still whole */
const wide = mask.safeRect(Object.assign({}, H, { src_x: 0, src_y: 0, src_w: L.w, src_h: L.h }), [], L.w, L.h);
ok(wide.w > s.w, `without the readouts it is wider (${wide.text})`);
eq(mask.safeRect({ x: 0, y: 0, w: 64, h: 32, src_x: 0, src_y: 0, src_w: 64, src_h: 32 }, [], 64, 32), null,
    'a host where nothing is whole: none');
/* the layout file, as Maps on cluster's patchd reads it */
const layouts = require(path.join(__dirname, '..', '..', '..', 'native', 'waze-on-cluster', 'patch', 'layouts.js'));
const text = fs.readFileSync(path.join(__dirname, '..', 'package', layouts.FILE_NAME), 'utf8');
const parsed = layouts.parseFile(fv.APP, text);
eq(parsed.refusals, [], `patchd takes ${layouts.FILE_NAME}`);
eq(parsed.layouts.map((l) => ({ name: l.name, w: l.w, h: l.h, safe: l.safe })),
    [{ name: L.name, w: L.w, h: L.h, safe: { w: s.w, h: s.h, x: s.x, y: s.y } }],
    'one layout: the one the host names, at its size, with the safe area computed here');
eq(H.layout, `${fv.APP}/${L.name}`, 'the host names it as <app id>/<name>');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package', 'package.json'), 'utf8'));
ok(pkg.name === fv.APP && pkg.files.indexOf(layouts.FILE_NAME) >= 0, 'beside the package.json named after the app, and in its files');

console.log(`test_mask: ${checks} checks passed`);
