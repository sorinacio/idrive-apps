// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const EventEmitter = require('events');
const { test, done, eq } = require('./t.js');
const { createTransport } = require('../transport.js');

/* a raw fake: `answers(line, t0)` returns the event lines to emit, for `call ` lines only (the `sub` line
   is ignored). An item is a string (emitted 5 ms apart) or {e, at} (emitted `at` ms after the call). */
function rawSpawn(answers) {
    const spawn = () => {
        const c = new EventEmitter();
        c.stdout = new EventEmitter();
        c.stdin = { write: (t) => t.split('\n').filter(Boolean).forEach((l) => {
            if (l.indexOf('call ') !== 0) return;
            (answers(l, c) || []).forEach((e, i) => {
                const at = typeof e === 'string' ? 5 * (i + 1) : e.at;
                setTimeout(() => c.stdout.emit('data', (typeof e === 'string' ? e : e.e) + '\n'), at);
            });
        }), end() {} };
        c.kill = () => {};
        spawn.child = c;
        return c;
    };
    return spawn;
}
function ev(addr, hex) {
    const uds = Buffer.from(hex, 'hex');
    const f = Buffer.concat([Buffer.from([0xf0, 0xf2, 0x71, 0x01, 0x0f, 0x0b, addr, 0, uds.length]), uds]);
    const len = Buffer.alloc(4); len.writeUInt32BE(f.length);
    return 'ev 0xf8a6 0x8001 ' + Buffer.concat([len, f]).toString('hex');
}

(async () => {
    await test('request line and a matching answer', async () => {
        const lines = [];
        const t = createTransport({ hmictl: 'x', startMs: 0, spawn: rawSpawn((l) => { lines.push(l); return /f24022/.test(l) ? [ev(0x40, '62307001')] : []; }) });
        const u = await t.send(0x40, 0x22, [0x30, 0x70]);
        eq(u.toString('hex'), '62307001');
        eq(lines, ['call 0xf8a6 128 1 1 f24022000002000000023070' + '00']);
    });
    await test('answers from another unit or service are ignored; timeout gives null', async () => {
        const t = createTransport({ hmictl: 'x', startMs: 0, replyMs: 60, spawn: rawSpawn(() => [ev(0x63, '62307001'), ev(0x40, '6e3070')]) });
        eq(await t.send(0x40, 0x22, [0x30, 0x70]), null);
    });
    await test('7F 78 extends the wait', async () => {
        /* 78 events every 30 ms (pendingMs 100), final answer at 190 ms (replyMs 40): without the extension it times out */
        const ps = [10, 40, 70, 100, 130, 160].map((at) => ({ e: ev(0x40, '7f2e78'), at })).concat([{ e: ev(0x40, '6e3070'), at: 190 }]);
        const t = createTransport({ hmictl: 'x', startMs: 0, replyMs: 40, pendingMs: 100, spawn: rawSpawn(() => ps) });
        eq((await t.send(0x40, 0x2e, [0x30, 0x70, 1])).toString('hex'), '6e3070');
    });
    await test('requests are serialised; tester address is configurable', async () => {
        const seen = [], arrive = [];
        let answered1 = 0;
        const t0 = Date.now();
        const spawn = rawSpawn((l) => {
            seen.push(l.slice(20, 26));
            arrive.push(Date.now() - t0);
            if (seen.length === 1) { setTimeout(() => { answered1 = Date.now() - t0; }, 50); return [{ e: ev(0x63, '62f18601'), at: 50 }]; }
            return [{ e: ev(0x63, '62f18603'), at: 5 }];
        });
        const t = createTransport({ hmictl: 'x', startMs: 0, spawn });
        const r = await Promise.all([t.send(0x63, 0x22, [0xf1, 0x86]), t.send(0x63, 0x22, [0xf1, 0x86], { src: 0xf4 })]);
        eq(r.map((u) => u.toString('hex')), ['62f18601', '62f18603']);
        eq(seen, ['f26322', 'f46322']);
        eq(arrive.length, 2);
        eq(arrive[1] >= 45 && arrive[1] >= answered1 - 5, true);
    });
    await test('child exit while a request is pending resolves null; later sends resolve null at once', async () => {
        const spawn = rawSpawn(() => []);
        const t = createTransport({ hmictl: 'x', startMs: 0, replyMs: 2000, spawn });
        const p = t.send(0x40, 0x22, [0x30, 0x70]);
        setTimeout(() => spawn.child.emit('exit', 1), 30);
        eq(await p, null);
        const t1 = Date.now();
        eq(await t.send(0x40, 0x22, [0x30, 0x70]), null);
        eq(Date.now() - t1 < 500, true);
    });
    await test('stdin error resolves the pending request null; later sends resolve null; stderr is drained', async () => {
        const spawn = () => {
            const c = new EventEmitter();
            c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = new EventEmitter();
            c.stdin.write = () => {}; c.stdin.end = () => {}; c.kill = () => {};
            spawn.child = c;
            return c;
        };
        const t = createTransport({ hmictl: 'x', startMs: 0, replyMs: 2000, spawn });
        eq(spawn.child.stderr.listenerCount('data') > 0, true);
        const p = t.send(0x40, 0x22, [0x30, 0x70]);
        setTimeout(() => spawn.child.stdin.emit('error', new Error('EPIPE')), 30);
        eq(await p, null);
        const t1 = Date.now();
        eq(await t.send(0x40, 0x22, [0x30, 0x70]), null);
        eq(Date.now() - t1 < 500, true);
    });
    done();
})();
