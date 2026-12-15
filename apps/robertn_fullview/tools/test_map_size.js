// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Drives src/map_size_hold.js (the map size held on patchd's socket) with
 * fake connections and a fake clock, then once through a real socket
 * against patchd's own request handling (native/waze-on-cluster/patch/
 * map_size.js).
 *
 *   node tools/test_map_size.js
 *
 * Covers: hold() asks once a connection is up, with the request's fields;
 * a reply in effect, and one under another app's newer request, and the
 * status that says another took over or gave it back; the request lives
 * with the connection: patchd gone (a close, an error, a refused connect)
 * is asked again on a new connection, BACKOFF_MS apart, growing, and from
 * the start again once a reply came; release() tells patchd and closes,
 * asks nothing more; a patchd without the command (no reply in REPLY_MS,
 * or refused while busy) and a request turned away (ok false) are logged
 * once and the connection kept, asked again only on a new one; nothing
 * asked while not held; close() closes without a word.
 */
const assert = require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const { MapSizeHold, BACKOFF_MS, REPLY_MS, PATCH_PATH } = require(path.join(SRC, 'map_size_hold.js'));

let checks = 0;
const ok = (cond, msg) => { checks++; assert(cond, msg); };
const eq = (got, want, msg) => { checks++; assert.deepStrictEqual(got, want, msg); };

const REQUEST = { w: 1088, h: 480, safe: '476x278+306+94', owner: 'robertn_fullview' };

function clock() {
    const c = { now: 1000, timers: [], id: 0 };
    c.setTimeout = (fn, ms) => { const t = { id: ++c.id, at: c.now + ms, fn }; c.timers.push(t); return t.id; };
    c.clearTimeout = (id) => { c.timers = c.timers.filter((t) => t.id !== id); };
    c.advance = (ms) => {
        const end = c.now + ms;
        for (;;) {
            const due = c.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!due) break;
            c.now = due.at;
            c.clearTimeout(due.id);
            due.fn();
        }
        c.now = end;
    };
    return c;
}

class FakeSock extends EventEmitter {
    constructor() {
        super();
        this.written = [];
        this.ended = false;
        this.destroyed = false;
    }
    setEncoding() {}
    write(s) { this.written.push(JSON.parse(s)); return true; }
    end() { this.ended = true; }
    destroy() { this.destroyed = true; }
    /* patchd's side */
    up() { this.emit('connect'); }
    say(obj) { this.emit('data', JSON.stringify(obj) + '\n'); }
    gone(err) { if (err) this.emit('error', Object.assign(new Error(err), { code: err })); this.emit('close'); }
}

function rig() {
    const c = clock();
    const r = { c, socks: [], paths: [], logs: [], changes: 0 };
    const log = { info: (m) => r.logs.push('info: ' + m), warn: (m) => r.logs.push('warn: ' + m) };
    r.hold = new MapSizeHold({ log, request: REQUEST, now: () => c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout,
        connect: (p) => { r.paths.push(p); const s = new FakeSock(); r.socks.push(s); return s; } });
    r.hold.on('change', () => r.changes++);
    r.last = () => r.socks[r.socks.length - 1];
    r.warns = () => r.logs.filter((l) => /^warn/.test(l));
    return r;
}

async function main() {
    /* ---- held, in effect ---- */
    let r = rig();
    eq(r.hold.status(), { state: 'off', reason: '' }, 'not held: off');
    eq(r.socks.length, 0, 'not held: no connection');
    r.hold.hold();
    eq([r.socks.length, r.paths[0], r.hold.status().state], [1, PATCH_PATH, 'connecting'], 'held: a connection to patchd\'s socket');
    eq(r.last().written, [], 'nothing written before it is up');
    r.last().up();
    eq(r.last().written, [{ cmd: 'map-size', w: 1088, h: 480, safe: '476x278+306+94', owner: 'robertn_fullview' }],
        'up: the request, once, with its fields');
    eq(r.hold.status().state, 'asked', 'asked');
    r.last().say({ ev: 'log', line: 'x' });
    r.last().say({ ev: 'status', state: 'patched', map_size: { size: '1088x480', owner: null } });
    eq(r.hold.status().state, 'asked', 'patchd\'s other lines change nothing before the reply');
    r.last().say({ ev: 'map-size-reply', ok: true, in_effect: true, map_size: { size: '1088x480', owner: 'robertn_fullview' } });
    eq(r.hold.status(), { state: 'held', reason: '' }, 'the reply: in effect');
    r.hold.hold();
    eq([r.socks.length, r.last().written.length], [1, 1], 'held again: nothing new');
    /* another app's newer request on top, then gone */
    r.last().say({ ev: 'status', map_size: { size: '1280x480', owner: 'robertn_other', waiting: ['robertn_fullview'] } });
    eq(r.hold.status(), { state: 'waiting', reason: 'robertn_other' }, 'another app\'s newer request: under it');
    r.last().say({ ev: 'status', map_size: { size: '1088x480', owner: 'robertn_fullview', waiting: [] } });
    eq(r.hold.status().state, 'held', 'that one gone: in effect again');
    r.c.advance(REPLY_MS * 2);
    eq([r.hold.status().state, r.warns()], ['held', []], 'answered: no timeout later');

    /* ---- patchd gone: asked again on a new connection, backing off ---- */
    r.last().gone('ECONNRESET');
    eq([r.socks.length, r.hold.status().state], [1, 'connecting'], 'closed: not at once');
    r.c.advance(BACKOFF_MS[0] - 1);
    eq(r.socks.length, 1, 'not before the first back-off');
    r.c.advance(1);
    eq(r.socks.length, 2, 'after BACKOFF_MS[0]: a new connection');
    r.last().gone('ENOENT');
    r.c.advance(BACKOFF_MS[1]);
    eq(r.socks.length, 3, 'refused: again after a longer wait');
    r.last().gone('ECONNREFUSED');
    r.c.advance(BACKOFF_MS[2] - 1);
    eq(r.socks.length, 3, 'growing');
    r.c.advance(1);
    eq(r.socks.length, 4, 'then the third');
    r.last().up();
    eq(r.last().written, [Object.assign({ cmd: 'map-size' }, REQUEST)], 'a new connection: asked again');
    r.last().say({ ev: 'map-size-reply', ok: true, in_effect: true, map_size: { size: '1088x480', owner: 'robertn_fullview' } });
    r.last().gone();
    r.c.advance(BACKOFF_MS[0]);
    eq(r.socks.length, 5, 'after a reply the back-off starts over');
    ok(r.logs.some((l) => /map size: patchd ECONNRESET; asking again in 1 s/.test(l)), 'the log says why and when');

    /* ---- released ---- */
    r.last().up();
    r.hold.release();
    const s5 = r.socks[4];
    eq(s5.written.slice(-1), [{ cmd: 'map-size', w: null }], 'released: given back');
    eq([s5.ended, r.hold.status()], [true, { state: 'off', reason: '' }], 'and the connection ended');
    s5.gone();
    r.c.advance(60000);
    eq(r.socks.length, 5, 'released: never asked again');
    r.hold.release();
    eq(r.socks.length, 5, 'released twice: nothing');
    /* released while not connected: no new connection, the retry dropped */
    r.hold.hold();
    r.last().gone('ENOENT');
    r.hold.release();
    r.c.advance(60000);
    eq(r.socks.length, 6, 'released while waiting to connect again: the retry dropped');

    /* ---- a patchd without the command ---- */
    r = rig();
    r.hold.hold();
    r.last().up();
    r.c.advance(REPLY_MS - 1);
    eq(r.hold.status().state, 'asked', 'waiting for the reply');
    r.c.advance(1);
    eq(r.hold.status().state, 'unsupported', 'no reply in REPLY_MS: a patchd without it');
    eq(r.warns().length, 1, 'logged');
    ok(!r.last().ended && !r.last().destroyed, 'the connection kept');
    r.c.advance(600000);
    eq([r.socks.length, r.last().written.length, r.warns().length], [1, 1, 1], 'not asked again on it, nor logged again');
    r.last().gone();
    r.c.advance(BACKOFF_MS[0]);
    r.last().up();
    eq(r.last().written.length, 1, 'a new connection (a patchd started again, maybe newer): asked again');
    r.c.advance(REPLY_MS);
    eq(r.warns().length, 1, 'still logged once');
    r.last().say({ ev: 'map-size-reply', ok: true, in_effect: true, map_size: { size: '1088x480', owner: 'robertn_fullview' } });
    eq(r.hold.status().state, 'held', 'a late reply: held');
    /* refused while busy (a patchd before the command) */
    r = rig();
    r.hold.hold();
    r.last().up();
    r.last().say({ ev: 'refused', cmd: 'apply', reason: 'another operation is running' });
    eq(r.hold.status().state, 'asked', 'another command\'s refusal is not this one\'s');
    r.last().say({ ev: 'refused', cmd: 'map-size', reason: 'another operation is running' });
    eq([r.hold.status().state, r.warns().length], ['unsupported', 1], 'refused: a patchd without it, logged');
    r.c.advance(REPLY_MS);
    eq(r.warns().length, 1, 'once');
    /* turned away */
    r = rig();
    r.hold.hold();
    r.last().up();
    r.last().say({ ev: 'map-size-reply', ok: false, reason: 'safe must be WxH+X+Y or full' });
    eq(r.hold.status(), { state: 'refused', reason: 'safe must be WxH+X+Y or full' }, 'turned away: says why');
    eq(r.warns().length, 1, 'logged');
    r.last().gone();
    r.c.advance(BACKOFF_MS[0]);
    r.last().up();
    r.last().say({ ev: 'map-size-reply', ok: false, reason: 'safe must be WxH+X+Y or full' });
    eq([r.warns().length, r.last().destroyed], [1, false], 'the same again on a new connection: logged once, carried on');
    /* close(): the app stopping */
    r.hold.close();
    eq([r.last().destroyed, r.hold.status().state], [true, 'off'], 'close(): the connection closed, no word');
    r.c.advance(60000);
    eq(r.socks.length, 2, 'and not opened again');
    /* a connect that throws */
    r = rig();
    const h2 = new MapSizeHold({ log: { info() {}, warn() {} }, request: REQUEST, now: () => r.c.now, setTimeout: r.c.setTimeout,
        clearTimeout: r.c.clearTimeout, connect: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } });
    h2.hold();
    eq(h2.status(), { state: 'connecting', reason: 'EACCES' }, 'a connect that throws: asked again later');
    h2.release();

    /* ---- through a real socket, with patchd's own request handling ---- */
    const ms = require(path.join(__dirname, '..', '..', '..', 'native', 'waze-on-cluster', 'patch', 'map_size.js'));
    const sockPath = process.platform === 'win32' ? `\\\\.\\pipe\\fv-ms-${process.pid}` : path.join(os.tmpdir(), `fv-ms-${process.pid}.sock`);
    if (process.platform !== 'win32') try { fs.unlinkSync(sockPath); } catch (e) { /* none */ }
    const requests = new ms.Requests();
    const seen = [];
    const server = net.createServer((sock) => {
        let buf = '';
        sock.setEncoding('utf8');
        sock.on('data', (d) => {
            buf += d;
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
                const msg = JSON.parse(buf.slice(0, nl));
                buf = buf.slice(nl + 1);
                seen.push(msg);
                const q = ms.parseRequest(msg);
                if (q.err) { sock.write(JSON.stringify({ ev: 'map-size-reply', ok: false, reason: q.err }) + '\n'); continue; }
                if (q.release) requests.release(sock);
                else requests.ask(sock, q);
                const cur = requests.current();
                sock.write(JSON.stringify({ ev: 'map-size-reply', ok: true, in_effect: !q.release && cur === q,
                    map_size: ms.statusOf(cur, requests.owners()) }) + '\n');
            }
        });
        sock.on('error', () => {});
        sock.on('close', () => requests.release(sock));
    });
    await new Promise((res) => server.listen(sockPath, res));
    const real = new MapSizeHold({ log: { info() {}, warn() {} }, request: REQUEST, path: sockPath });
    const until = (what, check) => new Promise((res, rej) => {
        const end = Date.now() + 3000;
        const poll = () => (check() ? res() : Date.now() > end ? rej(new Error('timed out: ' + what)) : setTimeout(poll, 10));
        poll();
    });
    real.hold();
    await until('held', () => real.status().state === 'held');
    const cur = requests.current();
    eq([cur && cur.owner, cur && cur.safe && `${cur.safe.w}x${cur.safe.h}+${cur.safe.x}+${cur.safe.y}`],
        ['robertn_fullview', '476x278+306+94'], 'a real patchd-like socket: the request in effect, as asked');
    real.release();
    await until('given back', () => requests.current() === null);
    eq(seen.map((m) => m.w), [1088, null], 'asked, then given back');
    real.close();
    await new Promise((res) => server.close(res));

    console.log(`test_map_size: ${checks} checks passed`);
}

main().catch((e) => {
    console.error('FAIL', e);
    process.exit(1);
});
