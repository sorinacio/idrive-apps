// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * A staged kit app's page drawn on the PC as the car draws it: on the kit's Recorder (record.js), with `own` set as
 * where the kit runs the screen (the GPU renderer with touch) or not (the software path), played into the kit's
 * software canvas (canvas.js) and encoded as PNG. The tabs are drawn on the page, as on the software path (on the
 * car, where the kit runs the screen, they are in the HMI's title strip).
 *
 *   const P = previewer('apps/<id>/package/javascript');
 *   const r = P.render((cv, t) => pg, { own: true, theme: 'm_tricolour' })   // draw returns its page.js frame
 *   r.png, r.targets ([{ x, y, w, h, key }]: the kit's, or the ring's in view), r.canvas
 *   problems(r)   -> what is wrong with the frame: [] when nothing
 */
const path = require('path');

function previewer(jsDir) {
    const { Recorder, play } = require(path.resolve(jsDir, 'kit', 'record.js'));
    const { Canvas } = require(path.resolve(jsDir, 'kit', 'canvas.js'));
    const themes = require(path.resolve(jsDir, 'kit', 'themes.js'));
    return {
        render(draw, o) {
            o = o || {};
            const t = themes.theme(o.theme || 'm_tricolour');
            const r = new Recorder(1600, 520, { textScale: 1 });
            r.reset();
            r.own = !!o.own;
            r.chrome = null;
            r.extra = 0;
            r.clear(t.bg);
            const pg = draw(r, t);
            const cv = new Canvas(1600, 520);
            play(r.words(), cv);
            const inView = (x) => !x.box || (x.y >= x.box.y - 1 && x.y + x.h <= x.box.y + x.box.h + 1);
            const targets = (o.own ? r.targets : (pg && pg.ring || []).filter(inView))
                .map((x) => ({ x: x.x, y: x.y, w: x.w, h: x.h, key: x.key }));
            return { png: cv.png(), targets, canvas: cv };
        },
    };
}
/** The share of the frame's pixels not of its first pixel's colour. */
function filled(cv) {
    const d = cv.d, n = d.length / 4;
    let other = 0;
    for (let i = 0; i < n; i++) if (d[i * 4] !== d[0] || d[i * 4 + 1] !== d[1] || d[i * 4 + 2] !== d[2]) other++;
    return other / n;
}
function problems(r) {
    const out = [];
    if (filled(r.canvas) < 0.01) out.push('empty frame');
    const T = r.targets;
    for (let i = 0; i < T.length; i++) {
        const a = T[i];
        if (a.x < 0 || a.y < 0 || a.x + a.w > 1600 || a.y + a.h > 520) out.push('off the page: ' + a.key);
        for (let j = i + 1; j < T.length; j++) {
            const b = T[j];
            if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.push('overlap: ' + a.key + ' / ' + b.key);
        }
    }
    return out;
}

module.exports = { previewer, problems, filled };
