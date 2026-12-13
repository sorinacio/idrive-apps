// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* A car behind a fake `hmictl serve`, modelled on BDC_BODY3 and HU_MGU on 2026-12-11. */
const EventEmitter = require('events');
const crypto = require('../crypto.js');

const ERASED = Buffer.from('05ffffffffffffff', 'hex');
const clone = (p) => { const o = {}; Object.keys(p).forEach((k) => { o[k] = Buffer.from(p[k]); }); return o; };

function sysOf(lay) {
    const by = (n) => lay.datagroups.filter((g) => g.name === n)[0];
    return { tl: by('TL_ID'), caf: by('CAF_ID'), sig: by('SIGNATURE') };
}
function contentOf(lay, pages) {
    const s = sysOf(lay);
    return Buffer.concat(lay.datagroups.filter((g) => g.cls === 'USER').map((g) => pages[g.did])
        .concat([s.tl ? pages[s.tl.did] : Buffer.alloc(0), pages[s.caf.did]]));
}
function svkFor(m) {
    const head = m.svkHead || Buffer.from('0101', 'hex');
    const entries = [Buffer.concat([Buffer.from([6]), Buffer.from(m.btld, 'hex'), Buffer.from([1, 2, 3])])]
        .concat(m.layouts.map((lay) => m.pages[sysOf(lay).caf.did]));
    const n = Buffer.alloc(2); n.writeUInt16BE(entries.length);
    return Buffer.concat([head, n].concat(entries));
}

function makeModule(addr, m) {
    let committed = clone(m.pages);
    let session = 1, unlocked = false, invalidated = false, checked = false, seed = null, silent = 0;
    const users = [];
    m.layouts.forEach((lay) => lay.datagroups.forEach((g) => { if (g.cls === 'USER') users.push(g.did); }));
    function endSession() {
        if (!checked) users.forEach((d) => { m.pages[d] = Buffer.from(committed[d]); });
        if (!checked && invalidated) {
            const keep = clone(m.pages);
            committed = clone(keep);
        }
        session = 1; unlocked = false; invalidated = false; checked = false;
    }
    function answer(sid, d) {
        const nrc = (c) => Buffer.from([0x7f, sid, c]);
        if (silent > 0) { silent--; return null; }
        const did = d.length >= 2 ? d.slice(0, 2).toString('hex').toUpperCase() : '';
        if (sid === 0x22) {
            if (did === 'F101') return Buffer.concat([Buffer.from([0x62, 0xf1, 0x01]), svkFor(m)]);
            if (did === 'F190') return Buffer.concat([Buffer.from([0x62, 0xf1, 0x90]), m.vin]);
            if (did === 'F150') return Buffer.from([0x62, 0xf1, 0x50, 0x01, 0x02, 0x03]);
            if (did === 'F186') return Buffer.from([0x62, 0xf1, 0x86, session]);
            if (did === '37FE') return Buffer.concat([Buffer.from([0x62, 0x37, 0xfe]), m.cps]);
            return m.pages[did] ? Buffer.concat([Buffer.from([0x62]), d.slice(0, 2), m.pages[did]]) : nrc(0x31);
        }
        if (sid === 0x10) {
            if (m.refuse && d[0] === 0x41) { silent = 2; return null; }
            if (d[0] === 0x41 && session !== 3) return nrc(0x22);
            if (d[0] === 0x01) endSession();
            if (d[0] === 0x03 || d[0] === 0x41) session = d[0];
            return Buffer.from([0x50, d[0], 0x00, 0x32, 0x01, 0xf4]);
        }
        if (sid === 0x11) {
            if (session === 1) return nrc(0x7f);
            endSession();
            silent = m.silentAfterReset === undefined ? 3 : m.silentAfterReset;
            m.resets = (m.resets || 0) + 1;
            return Buffer.from([0x51, d[0]]);
        }
        if (sid === 0x27) {
            if (m.refuse) { silent = 2; return null; }
            if (session !== 0x41) return nrc(0x7f);
            if (d[0] !== 0x01 && !seed) return nrc(0x24);
            if (d[0] === 0x01) { seed = require('crypto').randomBytes(8); return Buffer.concat([Buffer.from([0x67, 0x01]), seed]); }
            const blk = Buffer.alloc(16); Buffer.from(m.btld, 'hex').copy(blk, 4); seed.copy(blk, 8);
            if (!crypto.verifyCafd(blk, d.slice(1), m.l3)) return nrc(0x35);
            unlocked = true;
            return Buffer.from([0x67, 0x02]);
        }
        if (sid === 0x2e) {
            if (session !== 0x41) return nrc(0x7f);
            if (!unlocked) return nrc(0x33);
            if (did === '37FE') { m.cps = Buffer.from(d.slice(2)); if (checked) committed.__cps = m.cps; return Buffer.from([0x6e, 0x37, 0xfe]); }
            if (!m.pages[did] || d.length - 2 !== m.pages[did].length) return nrc(0x31);
            if (m.failWriteDid === did) return nrc(0x72);
            if (!invalidated && users.indexOf(did) >= 0) {
                invalidated = true;
                m.layouts.forEach((lay) => {
                    const s = sysOf(lay);
                    if (s.tl) m.pages[s.tl.did] = Buffer.alloc(m.pages[s.tl.did].length);
                    m.pages[s.caf.did] = Buffer.from(ERASED);
                    m.pages[s.sig.did] = Buffer.alloc(m.pages[s.sig.did].length);
                });
                m.cps = Buffer.alloc(7, 0xff);
            }
            m.pages[did] = Buffer.from(d.slice(2));
            return Buffer.from([0x6e, d[0], d[1]]);
        }
        if (sid === 0x31) {
            if (d.toString('hex') !== '010f01') return nrc(0x31);
            if (session !== 0x41) return nrc(0x22);
            if (m.layouts.some((lay) => m.pages[sysOf(lay).caf.did].equals(ERASED))) return nrc(0x22);
            const good = m.layouts.every((lay) => crypto.verifyCafd(contentOf(lay, m.pages), m.pages[sysOf(lay).sig.did], m.ncd));
            if (good) { committed = clone(m.pages); checked = true; }
            return Buffer.from([0x71, 0x01, 0x0f, 0x01, good ? 0 : 1]);
        }
        return nrc(0x11);
    }
    return { answer };
}

function ev(addr, uds) {
    const f = Buffer.concat([Buffer.from([0xf0, 0xf2, 0x71, 0x01, 0x0f, 0x0b, addr, (uds.length >> 8) & 0xff, uds.length & 0xff]), uds]);
    const len = Buffer.alloc(4); len.writeUInt32BE(f.length);
    return 'ev 0xf8a6 0x8001 ' + Buffer.concat([len, f, Buffer.alloc(4)]).toString('hex');
}

/* the tunnel's own end of a request nobody answered (f0 f2 7f 31 25) */
function endFrame() {
    const f = Buffer.from('f0f27f3125', 'hex');
    const len = Buffer.alloc(4); len.writeUInt32BE(f.length);
    return 'ev 0xf8a6 0x8001 ' + Buffer.concat([len, f, Buffer.from('000500000000', 'hex')]).toString('hex');
}

/* o.functional false: no module answers 0xDF (an older head unit); o.endFrames false: an absent address is only silent */
function createCar(modules, o) {
    o = o || {};
    const sims = {};
    Object.keys(modules).forEach((a) => { sims[a] = makeModule(Number(a), modules[a]); });
    const log = [];
    function spawn() {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        const emit = (s) => setImmediate(() => child.stdout.emit('data', s + '\n'));
        child.stdin = {
            write(text) {
                text.split('\n').filter(Boolean).forEach((line) => {
                    const m = /^call 0xf8a6 128 1 1 ([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})00[0-9a-f]{4}[0-9a-f]{8}([0-9a-f]*)00$/.exec(line);
                    if (!m) return;
                    const addr = parseInt(m[2], 16), sid = parseInt(m[3], 16), data = Buffer.from(m[4], 'hex');
                    log.push(('0' + addr.toString(16)).slice(-2) + ' ' + m[3] + m[4]);
                    if (addr === 0xdf) {   /* functional: each module's positive answer (negative ones are suppressed), then the end */
                        if (o.functional !== false) {
                            Object.keys(sims).forEach((a) => {
                                const u = sims[a].answer(sid, data);
                                if (u && u[0] !== 0x7f) emit(ev(Number(a), u));
                            });
                        }
                        if (o.endFrames !== false) setTimeout(() => child.stdout.emit('data', endFrame() + '\n'), 3);
                        return;
                    }
                    const sim = sims[addr];
                    if (!sim) { if (o.endFrames !== false) emit(endFrame()); return; }
                    if (modules[addr].pending78 && sid === 0x2e) {
                        setImmediate(() => child.stdout.emit('data', ev(addr, Buffer.from([0x7f, sid, 0x78])) + '\n'));
                    }
                    const u = sim.answer(sid, data);
                    if (u) setImmediate(() => child.stdout.emit('data', 'ok 00000001\n' + ev(addr, u) + '\n'));
                });
            },
            end() {}
        };
        child.kill = () => {};
        return child;
    }
    return { spawn, modules, log };
}
module.exports = { createCar, sysOf, contentOf, ERASED, endFrame };
