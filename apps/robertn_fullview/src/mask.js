// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * mask.js - the fade of the map along the KOMBI4 dials, and the part of the
 * map the driver sees whole.
 *
 * The map is hosted on cluster-render's 1920x720 panel (fullview.js HOST)
 * with mask_mode 1 and mask_feather FEATHER: cluster-render draws it with an
 * alpha that follows a curve along the KOMBI4 cluster's dial bezels, the top
 * of the panel and the bottom strip (PROTOCOL.md "Hosting another target",
 * its mask_alpha() in src/video_layer.cpp): whole between the dials,
 * falling to 0 over FEATHER px towards them, so BMW's own gauges, which the
 * KOMBI draws before the panel in the same picture, stay where the map is
 * transparent. The KOMBI does not take the panel's alpha over what it drew
 * before it: the map has to be drawn transparent there, as cluster-render
 * draws it, and no layer drawn over the map can bring the gauges back.
 *
 * The curve is the one Hyperionism's Cockpit+ fitted on the car
 * (github.com/Hyperionism/idrive7-cockpit-plus, native/fullview-patch.js,
 * GPL-3.0) without its per-pixel brightness term. maskAlpha() is the same
 * curve in JavaScript, at FEATHER, for the tests and for safeRect(): keep
 * the two alike (tools/test_mask.js runs cluster-render's own GLSL as
 * JavaScript and checks they agree).
 *
 * Node 8, no dependencies.
 */
'use strict';

const PANEL = { w: 1920, h: 720 };
const FEATHER = 52;   /* px: how far inside the curve the map fades out (the host's mask_feather) */
/* The host's rect (fullview.js HOST): no map outside it, and each of the
 * curve's distances is past the curve there. */
const OUTSIDE = { x0: 144, x1: 1776, y0: 76, y1: 616 };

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

/* The map's alpha at panel pixel (x, y) as cluster-render draws it: 1
 * where the map is whole, 0 where the gauges show (and outside the host's
 * rect, where there is no map). */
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

module.exports = { PANEL, FEATHER, OUTSIDE, maskAlpha, wholeHalfWidth, safeRect };
