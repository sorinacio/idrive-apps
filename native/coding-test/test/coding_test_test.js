// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* coding_test.js against a fake hmictl serve that answers as the G05's BDC
 * did on 2026-12-07 (session accepted, write refused with 7F 2E 33, block
 * unchanged), and as a BDC that would take the write.
 *   node native/coding-test/test/coding_test_test.js */
const assert = require('assert');
const EventEmitter = require('events');
const ct = require('../coding_test.js');

let checks = 0;
const eq = (a, b, m) => { checks++; assert.deepStrictEqual(a, b, m); };
const ok = (c, m) => { checks++; assert(c, m); };

const ORIGINAL = Buffer.from('7fff060a100a0ac92228c70000a80900', 'hex');

/* the TASU event line for a UDS answer from unit 0x40 */
function ev(uds) {
    const f = Buffer.concat([Buffer.from('f0f271010f0b4000', 'hex'), Buffer.from([uds.length]), Buffer.from(uds)]);
    const len = Buffer.alloc(4); len.writeUInt32BE(f.length);
    return 'ev 0xf8a6 0x8001 ' + Buffer.concat([len, f, Buffer.from([0, f.length]), Buffer.alloc(4)]).toString('hex');
}

/* a fake `hmictl serve`: answers each call line as a BDC would */
function fakeSpawn(bdc) {
    return () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.lines = [];
        child.stdin = {
            write: (l) => {
                l.split('\n').filter(Boolean).forEach((line) => {
                    child.lines.push(line);
                    const m = /^call 0xf8a6 128 1 1 f240([0-9a-f]{2})00[0-9a-f]{4}[0-9a-f]{8}([0-9a-f]*)00$/.exec(line);
                    if (!m) return;
                    const sid = parseInt(m[1], 16), data = Buffer.from(m[2], 'hex');
                    const ans = bdc(sid, data);
                    if (ans) setImmediate(() => child.stdout.emit('data', 'ok 00000001\n' + ev(ans) + '\n'));
                });
            },
            end: () => {}
        };
        child.kill = () => {};
        fakeSpawn.last = child;
        return child;
    };
}

/* a BDC: its block, and whether it takes writes without security access */
function bdc(block, takes) {
    const b = Buffer.from(block);
    return (sid, data) => {
        if (sid === 0x10) return [0x50, data[0], 0x00, 0x32, 0x01, 0xf4];
        if (sid === 0x22) return [0x62, 0x30, 0x70].concat(Array.from(b));
        if (sid === 0x2e) {
            if (!takes) return [0x7f, 0x2e, 0x33];
            data.slice(2).copy(b);
            return [0x6e, 0x30, 0x70];
        }
        return [0x7f, sid, 0x11];
    };
}

async function attempt(action, car) {
    const lines = [];
    const s = ct.session(fakeSpawn(car));
    const r = await ct.act(action, s, (l) => lines.push(l));
    s.close();
    return { r, lines, sent: fakeSpawn.last.lines };
}

(async () => {
    /* the frames */
    eq(ct.request(0x22, [0x30, 0x70]), 'call 0xf8a6 128 1 1 f2402200000200000002307000', 'a read as hmictl sends it');
    eq(ct.request(0x10, [0x03]), 'call 0xf8a6 128 1 1 f24010000001000000010300', 'the extended session');
    eq(ct.reply(ev([0x7f, 0x2e, 0x33])), { unit: 0x40, uds: Buffer.from([0x7f, 0x2e, 0x33]) }, 'a reply decoded');
    eq(ct.reply('ev 0xf8a6 0x8001 0000001cf0f271010f0b4000136230707fff060a100a0ac92228c70000a80900001c00000000').uds.toString('hex'),
        '6230707fff060a100a0ac92228c70000a80900', 'the car\'s own reply of 2026-12-07');
    eq(ct.explain(0x2e, Buffer.from([0x7f, 0x2e, 0x33])), 'refused: security access denied', 'the refusal in words');

    /* read */
    let t = await attempt('read', bdc(ORIGINAL, false));
    eq(t.r, { block: '7F FF 06 0A 10 0A 0A C9 22 28 C7 00 00 A8 09 00', value: 1 }, 'read: the block, 3 flashes');
    eq(t.sent.filter((l) => l.startsWith('call')).length, 1, 'read: one request');
    ok(t.sent[0] === 'sub 0xf8a6 128 1 1 0x8001', 'the reply subscribed in the same session first');

    /* the car of 2026-12-07: refused */
    t = await attempt('write5', bdc(ORIGINAL, false));
    const calls = t.sent.filter((l) => l.startsWith('call')).map((l) => l.slice(20, 26));
    eq(calls, ['f24022', 'f24010', 'f2402e', 'f24022', 'f24010'], 'write5: read, session, write, read, session back');
    ok(t.sent.some((l) => l.endsWith('3070' + '7fff060a100a0ac92228c70000a80a00' + '00')), 'only byte 14 changed: 09 -> 0A');
    ok(!t.sent.some((l) => /^call 0xf8a6 128 1 1 f240(27|31|11)/.test(l)), 'no security access, routine or reset sent');
    ok(t.lines.some((l) => /7F 2E 33 +refused: security access denied/.test(l)), 'the refusal shown');
    ok(t.lines[t.lines.length - 1] === 'the BDC kept its coding', 'the end: kept');
    eq(t.r.value, 1, 'still 3 flashes');

    /* a BDC that takes it, then back */
    const car = bdc(ORIGINAL, true);
    t = await attempt('write5', car);
    eq([t.r.value, t.lines[t.lines.length - 1]], [2, 'the BDC holds the new value'], 'taken: 5 flashes');
    t = await attempt('write5', car);
    ok(t.lines.some((l) => /nothing written/.test(l)) && t.r.value === 2, 'write5 again: not from 3 flashes, nothing written');
    t = await attempt('write3', car);
    eq([t.r.value, t.r.block], [1, '7F FF 06 0A 10 0A 0A C9 22 28 C7 00 00 A8 09 00'], 'write3: back to the original block');

    /* no answer */
    t = await attempt('read', () => null);
    ok(t.lines.some((l) => /could not be read: nothing sent/.test(l)), 'no answer: nothing sent');

    console.log(`coding_test: ${checks} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
