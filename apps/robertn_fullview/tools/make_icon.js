// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Writes the app's 140x140 tile icon (package/rhmiData/variantGroups/Common/
 * images/robertn_fullview_icon.png): the cluster's outline, wide and
 * rounded, with Maps on cluster's navigation cursor over all of it, in the
 * tile glyphs' light grey on transparent, supersampled 4x for smooth edges.
 *
 *   node tools/make_icon.js [out.png]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const N = 140, S = 4, COL = [235, 238, 242];

/* Coverage 0-1 of the glyph at (x, y), in icon pixels. */
function inside(x, y) {
    /* the cluster: a rounded rect outline, 6 px thick */
    const rx = 10, ry = 34, rw = 120, rh = 72, r = 22, th = 6;
    const d = (px, py, w, h, rr) => {
        const qx = Math.abs(px - (rx + w / 2)) - (w / 2 - rr), qy = Math.abs(py - (ry + h / 2)) - (h / 2 - rr);
        return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr;
    };
    const sd = d(x, y, rw, rh, r);
    if (sd <= 0 && sd >= -th) return true;
    /* the cursor: apex, bottom right, notch, bottom left */
    const cx = 70, top = 46, bottom = 94, half = 20, notch = (bottom - top) * 0.32;
    const pts = [[cx, top], [cx + half, bottom], [cx, bottom - notch], [cx - half, bottom]];
    let inPoly = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inPoly = !inPoly;
    }
    return inPoly;
}

function png(w, h, rgba) {
    const crcTable = [];
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
    }
    const crc = (b) => {
        let c = 0xffffffff;
        for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, 'ascii'), data]), sum = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        sum.writeUInt32BE(crc(body), 0);
        return Buffer.concat([len, body, sum]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = process.argv[2] ||
    path.join(__dirname, '..', 'package', 'rhmiData', 'variantGroups', 'Common', 'images', 'robertn_fullview_icon.png');
const px = Buffer.alloc(N * N * 4);
for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
        let hit = 0;
        for (let sy = 0; sy < S; sy++)
            for (let sx = 0; sx < S; sx++) if (inside(x + (sx + 0.5) / S, y + (sy + 0.5) / S)) hit++;
        const a = Math.round(255 * hit / (S * S));
        if (a) px.set([COL[0], COL[1], COL[2], a], (y * N + x) * 4);
    }
fs.writeFileSync(out, png(N, N, px));
console.log(`wrote ${out}`);
