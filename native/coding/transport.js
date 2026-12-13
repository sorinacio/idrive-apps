// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* One `hmictl serve` (IterioDev's comfort tool): UDS requests to any module, one at a time.
 *
 * The head unit's diagnostic tunnel (seen on the car on 2026-12-13) takes one request at a time and drops every
 * request sent while one is in it. A request nobody answers ends with the tunnel's own short frame
 * f0 f2 7f 31 25 (RoutineControl, noResponseFromSubnetComponent): about 3.3 s after a request to an absent address,
 * about 5.6 s after a functional one (0xDF), whose answers, one per module present, come within about a second.
 * That frame ends the wait: either the request waited for is the one that ended, or it was dropped. An answer
 * is matched by its address, its service and the echo of its first data bytes (the DID of a 22/2E, the routine
 * of a 31), so a late answer to an earlier request is never taken for another's. */
const cp = require('child_process');
const { hex2 } = require('./fsx.js');

const ECHO = { 0x10: 1, 0x11: 1, 0x22: 2, 0x27: 1, 0x2e: 2, 0x31: 3 };   /* data bytes a positive answer repeats */
const FUNCTIONAL = 0xdf;
function tunnelEnd(f) { return f.length >= 4 && f.length < 10 && f[0] === 0xf0 && f[2] === 0x7f && f[3] === 0x31; }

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
            if (tunnelEnd(f)) { finish(null); return; }
            if (f.length < 10) return;
            const u = f.slice(9);
            if (waiting.all) {   /* functional: every module's answer, but for "response pending" */
                if (u.length && !(u[0] === 0x7f && u[2] === 0x78)) waiting.all[f[6]] = Buffer.from(u);
                return;
            }
            if (f[6] !== waiting.target) return;
            if (u[0] === 0x7f && u[1] === waiting.sid && u[2] === 0x78) {
                clearTimeout(waiting.timer);
                waiting.timer = setTimeout(() => finish(null), pendingMs);
                return;
            }
            const echo = waiting.echo;
            if ((u[0] === waiting.sid + 0x40 && u.length >= 1 + echo.length && u.slice(1, 1 + echo.length).equals(echo)) ||
                (u[0] === 0x7f && u[1] === waiting.sid)) finish(Buffer.from(u));
        });
    });
    const onGone = () => { gone = true; finish(null); };
    child.on('error', onGone);
    child.on('exit', onGone);
    if (child.stdin && child.stdin.on) child.stdin.on('error', onGone);
    if (child.stderr && child.stderr.on) child.stderr.on('data', () => {});
    child.stdin.write('sub 0xf8a6 128 1 1 0x8001\n');
    function line(target, sid, d, o) {
        const h4 = ('0000' + d.length.toString(16)).slice(-4), h8 = ('00000000' + d.length.toString(16)).slice(-8);
        return 'call 0xf8a6 128 1 1 ' + hex2((o && o.src) || 0xf2).toLowerCase() + hex2(target).toLowerCase() +
            hex2(sid).toLowerCase() + '00' + h4 + h8 + d.toString('hex') + '00\n';
    }
    function sendNow(target, sid, data, o) {
        return new Promise((resolve) => {
            if (gone) { resolve(null); return; }
            const d = Buffer.from(data || []);
            waiting = { target, sid, echo: d.slice(0, ECHO[sid] || 0), resolve, timer: setTimeout(() => finish(null), (o && o.timeoutMs) || replyMs) };
            child.stdin.write(line(target, sid, d, o));
        });
    }
    /* One functional request: [{ addr, uds }] of every module that answered, in address order, once the tunnel ends
     * it (or after windowMs). */
    function broadcastNow(sid, data, o) {
        return new Promise((resolve) => {
            if (gone) { resolve([]); return; }
            const all = {};
            const done = () => resolve(Object.keys(all).map(Number).sort((a, b) => a - b).map((a) => ({ addr: a, uds: all[a] })));
            waiting = { target: FUNCTIONAL, sid, all, resolve: done, timer: setTimeout(() => finish(null), (o && o.windowMs) || 8000) };
            child.stdin.write(line(FUNCTIONAL, sid, Buffer.from(data || []), o));
        });
    }
    function queue(run) {
        const p = chain.then(run);
        chain = p.then(() => undefined, () => undefined);
        return p;
    }
    return {
        send(target, sid, data, o) { return queue(() => sendNow(target, sid, data, o)); },
        broadcast(sid, data, o) { return queue(() => broadcastNow(sid, data, o)); },
        close() {
            try { child.stdin.end(); } catch (e) { /* gone */ }
            try { child.kill(); } catch (e) { /* gone */ }
        }
    };
}
module.exports = { createTransport };
