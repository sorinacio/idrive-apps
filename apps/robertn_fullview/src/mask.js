// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * mask.js - the fade of the map along the KOMBI4 dials, drawn by this app's
 * own effect layer, and the part of the map the driver sees whole.
 *
 * The map is hosted on cluster-render's 1920x720 panel (fullview.js HOST)
 * just under this app's lowest layer there (PROTOCOL.md "Hosting from
 * layers": the anchor). That lowest layer is MASK: an effect over the whole
 * panel whose shader works out, for each panel pixel, the alpha a of a curve
 * that follows the KOMBI4 cluster's dial bezels, the top of the panel and the
 * bottom strip, and that is drawn with a blend that multiplies what is
 * already drawn there (the map) by it: colour and alpha times a
 * (PROTOCOL.md "Render state": blend_src zero, blend_dst src_alpha, the same
 * for alpha). The map stays whole between the dials and fades out over
 * FEATHER px towards them; where a is 0 the panel is left transparent, so
 * BMW's own gauges, drawn under the panel, show through. That relies on the
 * KOMBI compositing the panel by its alpha, as cluster-render's own masked
 * host did (a fork's cluster-render, 2026-12; it worked on a G05).
 *
 * The curve is the one Hyperionism's Cockpit+ fitted on the car
 * (github.com/Hyperionism/idrive7-cockpit-plus, native/fullview-patch.js,
 * GPL-3.0) without its per-pixel brightness term, as that cluster-render
 * mask had it (mask_alpha(), feather 52). maskAlpha() is the same curve in
 * JavaScript, for the tests and for safeRect(): keep the two alike (the
 * tests check that they hold the same numbers).
 *
 * Node 8, no dependencies.
 */
'use strict';

const PANEL = { w: 1920, h: 720 };
const FEATHER = 52;   /* px: how far inside the curve the map fades out */
/* Outside this rect of the panel the curve leaves nothing (each of its
 * distances is past the curve there): the shader returns 0 at once. */
const OUTSIDE = { x0: 144, x1: 1776, y0: 76, y1: 616 };

/* GLSL ES 1.00 float literal. */
function glf(v) {
    const s = String(v);
    return /[.e]/.test(s) ? s : s + '.0';
}

/* The effect layer's fragment shader: alpha a, colour 0 (the blend uses
 * only the alpha). v_uv runs over the layer's rect from its top-left, and
 * the layer is the whole panel, so v_uv times the panel's size is the
 * panel pixel. */
const MASK_FS = `#version 100
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
float smin_m(float a, float b, float k) {
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}
float mask_alpha(vec2 p) {
    if (p.x < ${glf(OUTSIDE.x0)} || p.x > ${glf(OUTSIDE.x1)} || p.y < ${glf(OUTSIDE.y0)} || p.y > ${glf(OUTSIDE.y1)})
        return 0.0;
    float ax = abs(p.x - 960.0);
    float f = ${glf(FEATHER)};
    if (ax < 620.0 - f * 1.4 && p.y > 112.0 + f * 1.2 && p.y < 598.0 - f)
        return 1.0;
    float half_w;
    float inv_sec;
    if (p.y <= 360.0) {
        float t = clamp((360.0 - p.y) * (1.0 / 237.0), 0.0, 1.4);
        half_w = 808.0 + t * (-42.11 + t * (-230.84 + t * (172.68 - 157.64 * t)));
        inv_sec = clamp(0.9935 + t * (-0.4654 - 0.1617 * t), 0.25, 1.0);
    } else {
        float t = clamp((p.y - 360.0) * (1.0 / 239.0), 0.0, 1.4);
        half_w = 808.0 + t * (-30.44 + t * (-144.06 + 18.44 * t));
        inv_sec = clamp(1.0045 + t * (-0.3488 + 0.0061 * t), 0.6, 1.0);
    }
    float sd_side = (ax - half_w) * inv_sec;
    float t_top = clamp(ax * (1.0 / 560.0), 0.0, 1.4);
    float sd_top = 86.0 + 26.0 * t_top * t_top - p.y;
    float t_bot = clamp(ax * (1.0 / 560.0), 0.0, 1.0);
    float sd_bot = p.y - (606.0 - 8.0 * t_bot * t_bot);
    float f_top = clamp(f * 0.85, 24.0, 92.0);
    float f_bot = clamp(f * 0.85, 28.0, 64.0);
    float nd = -smin_m(-(sd_side / f), -(sd_top / f_top), 0.45);
    nd = -smin_m(-nd, -(sd_bot / f_bot), 0.45);
    return 1.0 - smoothstep(-1.0, 0.0, nd);
}
void main() {
    gl_FragColor = vec4(0.0, 0.0, 0.0, mask_alpha(v_uv * vec2(${glf(PANEL.w)}, ${glf(PANEL.h)})));
}`;

/* The effect layer: the whole panel, under every other layer of the app
 * (class content, below the text's overlay), multiplying what is under it
 * by the shader's alpha. Hidden until the map is on the whole cluster. */
const MASK = {
    target: 'panel', klass: 'content', z: 0, x: 0, y: 0, w: PANEL.w, h: PANEL.h, fs: MASK_FS,
    blend_src: 'zero', blend_dst: 'src_alpha', blend_src_alpha: 'zero', blend_dst_alpha: 'src_alpha', visible: false
};

function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
}

function smin(a, b, k) {
    const h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return b * (1 - h) + a * h - k * h * (1.0 - h);
}

function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
    return t * t * (3 - 2 * t);
}

/* The shader's alpha at panel pixel (x, y): 1 where the map is whole, 0
 * where the gauges show. */
function maskAlpha(x, y) {
    if (x < 144.0 || x > 1776.0 || y < 76.0 || y > 616.0)
        return 0.0;
    const ax = Math.abs(x - 960.0);
    const f = 52.0;
    if (ax < 620.0 - f * 1.4 && y > 112.0 + f * 1.2 && y < 598.0 - f)
        return 1.0;
    let half_w, inv_sec;
    if (y <= 360.0) {
        const t = clamp((360.0 - y) * (1.0 / 237.0), 0.0, 1.4);
        half_w = 808.0 + t * (-42.11 + t * (-230.84 + t * (172.68 - 157.64 * t)));
        inv_sec = clamp(0.9935 + t * (-0.4654 - 0.1617 * t), 0.25, 1.0);
    } else {
        const t = clamp((y - 360.0) * (1.0 / 239.0), 0.0, 1.4);
        half_w = 808.0 + t * (-30.44 + t * (-144.06 + 18.44 * t));
        inv_sec = clamp(1.0045 + t * (-0.3488 + 0.0061 * t), 0.6, 1.0);
    }
    const sd_side = (ax - half_w) * inv_sec;
    const t_top = clamp(ax * (1.0 / 560.0), 0.0, 1.4);
    const sd_top = 86.0 + 26.0 * t_top * t_top - y;
    const t_bot = clamp(ax * (1.0 / 560.0), 0.0, 1.0);
    const sd_bot = y - (606.0 - 8.0 * t_bot * t_bot);
    const f_top = clamp(f * 0.85, 24.0, 92.0);
    const f_bot = clamp(f * 0.85, 28.0, 64.0);
    let nd = -smin(-(sd_side / f), -(sd_top / f_top), 0.45);
    nd = -smin(-nd, -(sd_bot / f_bot), 0.45);
    return 1.0 - smoothstep(-1.0, 0.0, nd);
}

/* How far from the panel's middle (x 960) the map is whole on the pixel
 * row y (its centre y + 0.5): the largest whole-pixel half width with
 * alpha 1 out to it, both sides (the curve is the same both sides, and
 * falls as it goes out). */
function wholeHalfWidth(y) {
    const at = (h) => maskAlpha(960 + h - 0.5, y + 0.5) >= 1 && maskAlpha(960 - h + 0.5, y + 0.5) >= 1;
    if (!at(1)) return 0;
    let lo = 1, hi = PANEL.w / 2;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (at(mid)) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

function ceilEven(v) {
    return Math.ceil(v / 2 - 1e-9) * 2;
}

function floorEven(v) {
    return Math.floor(v / 2 + 1e-9) * 2;
}

/* The map's safe area (patchd's map-size "safe", WxH+X+Y in map pixels):
 * the largest rectangle, centred on the panel's middle, of panel pixels
 * that show the map whole: inside host's rect, with mask alpha 1, and
 * clear of keepOut (panel rects this app draws over the map: the speed,
 * the on-board computer's pages). Turned into map pixels through host's
 * src rect, rounded inward to even numbers. host: { x, y, w, h, src_x,
 * src_y, src_w, src_h } (fullview.js HOST); mapW, mapH: the map's size.
 * { w, h, x, y, text }, or null when no such rectangle is big enough for
 * patchd (8x16). */
function safeRect(host, keepOut, mapW, mapH) {
    const rows = [];
    for (let y = host.y; y < host.y + host.h; y++) {
        let half = Math.min(wholeHalfWidth(y), 960 - host.x, host.x + host.w - 960);
        (keepOut || []).forEach((r) => {
            if (y < r.y || y >= r.y + r.h) return;
            if (r.x + r.w <= 960) half = Math.min(half, 960 - (r.x + r.w));
            else if (r.x >= 960) half = Math.min(half, r.x - 960);
            else half = 0;
        });
        rows.push(Math.max(0, half));
    }
    /* the largest area over every run of rows */
    let best = null;
    for (let i = 0; i < rows.length; i++) {
        let half = Infinity;
        for (let j = i; j < rows.length && rows[j] > 0; j++) {
            half = Math.min(half, rows[j]);
            const area = 2 * half * (j - i + 1);
            if (!best || area > best.area) best = { area, top: host.y + i, bottom: host.y + j + 1, half };
        }
    }
    if (!best) return null;
    const kx = host.src_w / host.w, ky = host.src_h / host.h;
    const x0 = ceilEven(host.src_x + (960 - best.half - host.x) * kx);
    const x1 = floorEven(host.src_x + (960 + best.half - host.x) * kx);
    const y0 = ceilEven(host.src_y + (best.top - host.y) * ky);
    const y1 = floorEven(host.src_y + (best.bottom - host.y) * ky);
    const r = { w: x1 - x0, h: y1 - y0, x: x0, y: y0 };
    if (r.w < 8 || r.h < 16 || r.x < 0 || r.y < 0 || r.x + r.w > mapW || r.y + r.h > mapH) return null;
    r.text = `${r.w}x${r.h}+${r.x}+${r.y}`;
    return r;
}

module.exports = { PANEL, FEATHER, OUTSIDE, MASK_FS, MASK, maskAlpha, wholeHalfWidth, safeRect };
