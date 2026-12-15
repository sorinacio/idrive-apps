// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Checks src/mask.js: the effect layer that fades the map out along the
 * KOMBI4 dials, its shader and the same curve in JavaScript, and the safe
 * area the app asks patchd for.
 *
 *   node tools/test_mask.js
 *
 * Covers: the layer (the whole panel, class content, hidden, the blend that
 * multiplies colour and alpha by the shader's alpha); the shader (GLSL ES
 * 1.00, the panel pixel from v_uv, no texture, colour 0, its constants the
 * JavaScript curve's, and with glslangValidator where this machine has it,
 * a fragment shader that compiles); the curve (whole between the dials, 0
 * at the dials' rings, the corners and outside the host's rect, falling
 * outward on every row, the old cluster-render mask's numbers at sample
 * points); the safe area (inside the shown part of the map and its whole
 * part, clear of the readouts, even, inside patchd's limits; the fixed
 * request for HOST and KEEP_OUT).
 */
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const mask = require(path.join(SRC, 'mask.js'));
const fv = require(path.join(SRC, 'fullview.js'));

let checks = 0;
const ok = (cond, msg) => { checks++; assert(cond, msg); };
const eq = (got, want, msg) => { checks++; assert.deepStrictEqual(got, want, msg); };

/* ---- the layer ---- */
const M = mask.MASK;
eq([M.target, M.x, M.y, M.w, M.h], ['panel', 0, 0, 1920, 720], 'the mask covers the whole panel');
eq([M.klass, M.visible], ['content', false], 'class content (under the readouts\' overlay), hidden until shown');
eq([M.blend_src, M.blend_dst, M.blend_src_alpha, M.blend_dst_alpha], ['zero', 'src_alpha', 'zero', 'src_alpha'],
    'what is under it times the shader\'s alpha, colour and alpha');
ok(M.blend === undefined && M.color_mask === undefined, 'no preset or channel mask of its own');

/* ---- the shader ---- */
const fs1 = mask.MASK_FS;
ok(/^#version 100\n/.test(fs1), 'GLSL ES 1.00, as the service\'s vertex shader');
ok(/varying vec2 v_uv;/.test(fs1) && /v_uv \* vec2\(1920\.0, 720\.0\)/.test(fs1), 'the panel pixel from v_uv over the whole panel');
ok(!/sampler|texture2D/.test(fs1), 'no texture');
ok(/gl_FragColor = vec4\(0\.0, 0\.0, 0\.0, mask_alpha\(/.test(fs1), 'colour 0, alpha the curve');
ok(Buffer.byteLength(fs1) < 65536, 'within the service\'s shader size');
ok(/GL_FRAGMENT_PRECISION_HIGH/.test(fs1), 'highp where the GPU has it');
/* the same numbers in both: every literal of the GLSL curve is the JavaScript's, and back */
const nums = (s) => (s.match(/(?<![\w.])\d+\.\d+|(?<![\w.])\d+(?![\w.])/g) || []).map(Number).filter((n) => n !== 0 && n !== 1).sort((a, b) => a - b);
const glslCurve = fs1.slice(fs1.indexOf('float mask_alpha'), fs1.indexOf('void main'));
const jsCurve = mask.maskAlpha.toString();
eq(Array.from(new Set(nums(glslCurve))), Array.from(new Set(nums(jsCurve))), 'the shader\'s curve and maskAlpha() hold the same numbers');
ok(/float f = 52\.0;/.test(fs1) && mask.FEATHER === 52, 'feather 52, as the old host\'s default');
/* compiled where this machine has glslangValidator */
const validator = cp.spawnSync('glslangValidator', ['--version'], { encoding: 'utf8' });
if (!validator.error && validator.status === 0) {
    const f = path.join(os.tmpdir(), `fv-mask-${process.pid}.frag`);
    fs.writeFileSync(f, fs1);
    const r = cp.spawnSync('glslangValidator', [f], { encoding: 'utf8' });
    fs.unlinkSync(f);
    ok(r.status === 0, `glslangValidator: the mask compiles as a GLSL ES 1.00 fragment shader\n${r.stdout}${r.stderr}`);
    console.log('(glslangValidator: the shader compiles)');
} else {
    console.log('(no glslangValidator on this machine: the shader not compiled)');
}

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
const H = fv.HOST;
const s = mask.safeRect(H, fv.KEEP_OUT, 1088, 480);
ok(s && s.w % 2 === 0 && s.h % 2 === 0 && s.x % 2 === 0 && s.y % 2 === 0, `even numbers: ${s && s.text}`);
ok(s.w >= 8 && s.h >= 16 && s.x + s.w <= 1088 && s.y + s.h <= 480, 'inside patchd\'s limits (8x16 at least, in the 1088x480 map)');
ok(s.y >= H.src_y && s.y + s.h <= H.src_y + H.src_h && s.x >= H.src_x && s.x + s.w <= H.src_x + H.src_w, 'inside the part of the map shown');
const toPanel = (mx, my) => [H.x + (mx - H.src_x) * H.w / H.src_w, H.y + (my - H.src_y) * H.h / H.src_h];
const [l, top] = toPanel(s.x, s.y), [r, bottom] = toPanel(s.x + s.w, s.y + s.h);
/* every panel pixel it covers (its centre inside) */
let notWhole = 0;
for (let py = Math.floor(top); py < bottom; py++)
    for (let px = Math.floor(l); px < r; px++)
        if (px + 0.5 >= l && px + 0.5 <= r && py + 0.5 >= top && py + 0.5 <= bottom && a(px + 0.5, py + 0.5) < 1) notWhole++;
eq(notWhole, 0, 'the map whole all over it');
ok(fv.KEEP_OUT.every((k) => r <= k.x || l >= k.x + k.w || bottom <= k.y || top >= k.y + k.h), 'clear of the speed, its unit and the pages');
ok(Math.abs((l + r) / 2 - 960) <= 2, 'centred between the dials');
eq(s.text, '476x278+306+94', 'the request: 476x278 at 306,94 of the 1088x480 map');
eq(fv.mapSizeRequest(), { w: 1088, h: 480, owner: 'robertn_fullview', safe: '476x278+306+94' }, 'what the app asks patchd for');
/* without the readouts: wider, still whole */
const wide = mask.safeRect(H, [], 1088, 480);
ok(wide.w > s.w, `without the readouts it is wider (${wide.text})`);
eq(mask.safeRect({ x: 0, y: 0, w: 64, h: 32, src_x: 0, src_y: 0, src_w: 64, src_h: 32 }, [], 64, 32), null,
    'a host where nothing is whole: none (the request goes without a safe area)');
/* the limits patchd's map_size.js parseRequest checks */
const ms = require(path.join(__dirname, '..', '..', '..', 'native', 'waze-on-cluster', 'patch', 'map_size.js'));
const req = ms.parseRequest(Object.assign({ cmd: 'map-size' }, fv.mapSizeRequest()));
ok(!req.err && req.w === 1088 && req.h === 480 && req.safe && req.safe.w === s.w && req.owner === 'robertn_fullview',
    `patchd takes the request: ${JSON.stringify(req)}`);

console.log(`test_mask: ${checks} checks passed`);
