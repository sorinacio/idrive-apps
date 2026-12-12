// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* One `hmictl serve` (IterioDev's comfort tool): UDS requests to any module, one at a time. */
const cp = require('child_process');
const { hex2 } = require('./fsx.js');

function createTransport(opts) {
    opts = opts || {};
    const replyMs = opts.replyMs || 6000, pendingMs = opts.pendingMs || 10000;
    const child = (opts.spawn || cp.spawn)(opts.hmictl, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '', waiting = null, gone = false;
    let chain = new Promise((r) => setTimeout(r, opts.startMs === undefined ? 300 : opts.startMs));
    function finish(u) {
        if (!waiting) return;
        const w = waiting;
        waiting = null;
        clearTimeout(w.timer);
        w.resolve(u);
    }
    child.stdout.on('data', (d) => {
        buf += d;
        const lines = buf.split('\n');
        buf = lines.pop();
        lines.forEach((l) => {
            const m = /^ev 0xf8a6 0x8001 ([0-9a-f]+)\s*$/i.exec(l.trim());
            if (!m || !waiting) return;
            const b = Buffer.from(m[1], 'hex');
            if (b.length < 4) return;
            const f = b.slice(4, 4 + b.readUInt32BE(0));
            if (f.length < 10 || f[6] !== waiting.target) return;
            const u = f.slice(9);
            if (u[0] === 0x7f && u[1] === waiting.sid && u[2] === 0x78) {
                clearTimeout(waiting.timer);
                waiting.timer = setTimeout(() => finish(null), pendingMs);
                return;
            }
            if (u[0] === waiting.sid + 0x40 || (u[0] === 0x7f && u[1] === waiting.sid)) finish(Buffer.from(u));
        });
    });
    const onGone = () => { gone = true; finish(null); };
    child.on('error', onGone);
    child.on('exit', onGone);
    if (child.stdin && child.stdin.on) child.stdin.on('error', onGone);
    if (child.stderr && child.stderr.on) child.stderr.on('data', () => {});
    child.stdin.write('sub 0xf8a6 128 1 1 0x8001\n');
    function sendNow(target, sid, data, o) {
        return new Promise((resolve) => {
            if (gone) { resolve(null); return; }
            const d = Buffer.from(data || []);
            const h4 = ('0000' + d.length.toString(16)).slice(-4), h8 = ('00000000' + d.length.toString(16)).slice(-8);
            waiting = { target, sid, resolve, timer: setTimeout(() => finish(null), (o && o.timeoutMs) || replyMs) };
            child.stdin.write('call 0xf8a6 128 1 1 ' + hex2((o && o.src) || 0xf2).toLowerCase() + hex2(target).toLowerCase() +
                hex2(sid).toLowerCase() + '00' + h4 + h8 + d.toString('hex') + '00\n');
        });
    }
    return {
        send(target, sid, data, o) {
            const p = chain.then(() => sendNow(target, sid, data, o));
            chain = p.then(() => undefined, () => undefined);
            return p;
        },
        close() {
            try { child.stdin.end(); } catch (e) { /* gone */ }
            try { child.kill(); } catch (e) { /* gone */ }
        }
    };
}
module.exports = { createTransport };
