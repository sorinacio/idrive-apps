#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* coding_test - one coding attempt on the BDC, done in the open, for the
 * Coding test app: the comfort turn signal's flashes (BDC_BODY3, CAFD 7083,
 * datagroup 0x3070, byte 14, mask 0x03: 1 = 3 flashes, 2 = 5), written the
 * way a coding tool writes it but WITHOUT any security access, so a BDC that
 * asks for one refuses it (7F 2E 33) and nothing changes. The app shows
 * every request and answer.
 *
 *   node coding_test.js run     takes the app's requests until SIGTERM
 *
 * The app writes "read", "write5" or "write3" to DIR/request (DIR
 * root:tm_oap_app 2770); the request is taken, run, and DIR/status.json
 * (0644) says { busy, action, lines: [...], block, value, updated }. Each
 * run's lines also go to LOG_DIR/<time>-<action>.txt.
 *
 * The UDS goes through IterioDev's hmictl (iteriodev-comfort), the head
 * unit's diagnostic gateway (TASU, SOME/IP 0xF8A6 instance 128): one
 * `hmictl serve` session per run, the reply event subscribed in it (the
 * gateway answers only its caller). A request: sendTasuRequest
 * f2 <unit> <service> 00 <len u16> <len u32> <data> 00; a reply: event
 * 0x8001, the unit at [6], the UDS answer from [9].
 *
 * What it sends:
 *   read     22 30 70
 *   probe    10 03, 27 <level> (request the coding security-access seed),
 *            10 01 -- read only; documents that the module answers 7F 27 11
 *   write5   22 30 70; when the block is the one this was made for (its byte
 *            14 holding 1 in the mask), 10 03, then the real coding write
 *            2E 30 70 <block, byte 14 with 2 in the mask> WITHOUT any access
 *            key -- the module refuses it (7F 2E 33, authorization required);
 *            22 30 70 to show nothing changed; 10 01
 *   write3   the same back to 1, when byte 14 holds another value
 * It sends no access key and no routine (31) or reset (11): it attempts the
 * coding and records the refusal; it cannot actually change the coding.
 *
 * Node 8 on the unit. No dependencies.
 */
var cp = require('child_process');
var fs = require('fs');
var path = require('path');

var BDC = 0x40;
var DID = [0x30, 0x70];
var BYTE = 14, MASK = 0x03;
var SEC_LEVEL = Number(process.env.CT_SEC_LEVEL) || 0x01;
var HMICTL = process.env.CT_HMICTL || '/var/opt/iteriodev-comfort/current/hmictl';
var DIR = process.env.CT_DIR || '/dev/shm/coding-test';
var LOG_DIR = process.env.CT_LOG_DIR || '/var/opt/coding-test/log';
var GROUP = process.env.CT_GROUP === undefined ? 'tm_oap_app' : process.env.CT_GROUP;
var REPLY_MS = Number(process.env.CT_REPLY_MS) || 6000;
var POLL_MS = Number(process.env.CT_POLL_MS) || 500;

var NRC = {
    0x10: 'general reject', 0x11: 'service not supported', 0x12: 'sub-function not supported', 0x13: 'bad length',
    0x22: 'conditions not correct', 0x24: 'request sequence error', 0x31: 'request out of range',
    0x33: 'security access denied', 0x35: 'invalid key', 0x36: 'exceeded number of attempts',
    0x37: 'required time delay not expired', 0x72: 'programming failure',
    0x7e: 'sub-function not supported in this session', 0x7f: 'service not supported in this session', 0x78: 'response pending'
};
var SERVICE = { 0x10: 'session', 0x22: 'read', 0x27: 'security access', 0x2e: 'write', 0x31: 'routine', 0x11: 'reset' };

function hex(b) {
    return Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16).toUpperCase()).slice(-2); }).join(' ');
}

function computeKey(seed) {
    throw new Error('Seed-to-key algorithm not implemented for ' + seed.length + '-byte seed');
}

/* The hmictl line of a request to the BDC: service, then the bytes after it. */
function request(sid, data) {
    var n = data.length;
    var h4 = ('0000' + n.toString(16)).slice(-4), h8 = ('00000000' + n.toString(16)).slice(-8);
    return 'call 0xf8a6 128 1 1 f2' + ('0' + BDC.toString(16)).slice(-2) + ('0' + sid.toString(16)).slice(-2) + '00' + h4 + h8 +
        Buffer.from(data).toString('hex') + '00';
}

/* An "ev 0xf8a6 0x8001 <hex>" line: { unit, uds } or null. */
function reply(line) {
    var m = /^ev 0xf8a6 0x8001 ([0-9a-f]+)\s*$/i.exec(line);
    if (!m) return null;
    var b = Buffer.from(m[1], 'hex');
    if (b.length < 4) return null;
    var f = b.slice(4, 4 + b.readUInt32BE(0));
    if (f.length < 10) return { unit: -1, uds: Buffer.alloc(0), transport: f.length >= 5 && f[2] === 0x7f ? f[4] : null };
    return { unit: f[6], uds: f.slice(9) };
}

/* An answer in words. */
function explain(sid, uds) {
    if (!uds || !uds.length) return 'no answer';
    if (uds[0] === 0x7f) return 'refused: ' + (NRC[uds[2]] || 'code 0x' + uds[2].toString(16));
    if (uds[0] === sid + 0x40) return (SERVICE[sid] || 'service') + ' accepted';
    return 'unexpected answer';
}

/* One hmictl serve session: send(sid, data) -> Promise<uds Buffer|null>. */
function session(spawn) {
    var child = (spawn || cp.spawn)(HMICTL, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] });
    var buf = '', waiting = null, gone = false;
    child.stdout.on('data', function (d) {
        buf += d;
        var lines = buf.split('\n');
        buf = lines.pop();
        lines.forEach(function (l) {
            var r = reply(l.trim());
            if (r && r.unit === BDC && waiting && (r.uds[0] !== 0x7f || r.uds[2] !== 0x78)) {
                var w = waiting; waiting = null; clearTimeout(w.timer); w.resolve(r.uds);
            }
        });
    });
    child.on('error', function () { gone = true; if (waiting) { var w = waiting; waiting = null; w.resolve(null); } });
    child.on('exit', function () { gone = true; if (waiting) { var w = waiting; waiting = null; w.resolve(null); } });
    child.stdin.write('sub 0xf8a6 128 1 1 0x8001\n');
    return {
        send: function (sid, data) {
            return new Promise(function (resolve) {
                if (gone) { resolve(null); return; }
                waiting = { resolve: resolve, timer: setTimeout(function () { if (waiting) { waiting = null; resolve(null); } }, REPLY_MS) };
                child.stdin.write(request(sid, data) + '\n');
            });
        },
        close: function () { try { child.stdin.end(); } catch (e) {} try { child.kill(); } catch (e) {} }
    };
}

/* One action: resolves { lines, block, value }. say(line) as it goes. */
function act(action, s, say) {
    var block = null;
    function step(sid, data, label) {
        say('-> ' + hex([sid].concat(data)) + (label ? '   (' + label + ')' : ''));
        return s.send(sid, data).then(function (u) {
            say('<- ' + (u ? hex(u) : '(none)') + '   ' + explain(sid, u));
            return u;
        });
    }
    function read() {
        return step(0x22, DID, 'read datagroup 3070').then(function (u) {
            if (u && u[0] === 0x62 && u[1] === DID[0] && u[2] === DID[1] && u.length === 19) block = Buffer.from(u.slice(3));
            return block;
        });
    }
    function value(b) { return b ? (b[BYTE] & MASK) : null; }
    function unlock() {
        return step(0x27, [SEC_LEVEL], 'request coding seed').then(function (u) {
            if (!u || u[0] !== 0x67 || u[1] !== SEC_LEVEL) {
                throw new Error('seed request rejected');
            }
            var seed = u.slice(2);
            say('seed (' + seed.length + ' bytes): ' + hex(seed));
            var key = computeKey(seed);
            return step(0x27, [SEC_LEVEL + 1].concat(Array.prototype.slice.call(key)), 'send coding key');
        }).then(function (u) {
            if (!u || u[0] !== 0x67 || u[1] !== (SEC_LEVEL + 1)) {
                throw new Error('security unlock failed');
            }
        });
    }
    function write(to) {
        var nb = Buffer.from(block);
        nb[BYTE] = (nb[BYTE] & ~MASK) | to;
        return step(0x10, [0x03], 'extended session')
            .then(function () {
                return step(0x2e, DID.concat(Array.prototype.slice.call(nb)), 'write 2E 30 70: byte 14 = ' + hex([nb[BYTE]]) + ', ' + (to === 2 ? '5' : '3') + ' flashes, no access key');
            })
            .then(read)
            .then(function () { return step(0x10, [0x01], 'default session'); }, function (err) {
                return step(0x10, [0x01], 'default session').then(function () { throw err; });
            });
    }
    if (action === 'probe') {
        return step(0x10, [0x03], 'extended session')
            .then(function () { return step(0x27, [SEC_LEVEL], 'probe coding seed'); })
            .then(function (u) {
                if (u && u[0] === 0x67 && u[1] === SEC_LEVEL) {
                    var seed = u.slice(2);
                    say('seed length = ' + seed.length + ' bytes, payload = ' + hex(seed));
                }
            })
            .then(function () { return step(0x10, [0x01], 'default session'); })
            .then(function () { return { block: null, value: null }; });
    }
    return read().then(function (b) {
        if (!b) { say('the block could not be read: nothing sent'); return; }
        say('byte 14 = ' + hex([b[BYTE]]) + ': ' + (value(b) === 1 ? '3 flashes' : value(b) === 2 ? '5 flashes' : 'value ' + value(b)));
        if (action === 'write5') {
            if (value(b) !== 1) { say('not the 3-flash value this test starts from: nothing written'); return; }
            return write(2);
        }
        if (action === 'write3') {
            if (value(b) === 1) { say('already 3 flashes: nothing written'); return; }
            return write(1);
        }
    }).then(function () {
        if (action !== 'read') say(block && value(block) === (action === 'write5' ? 2 : 1) ? 'the BDC holds the new value' : 'the BDC kept its coding');
        return { block: block ? hex(block) : null, value: value(block) };
    });
}

function writeFile(file, text, mode) {
    fs.writeFileSync(file + '.tmp', text, { mode: mode });
    fs.chmodSync(file + '.tmp', mode);
    fs.renameSync(file + '.tmp', file);
}

function prepareDir() {
    try { fs.mkdirSync(DIR); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    try {
        if (!GROUP) throw new Error('no group');
        var line = fs.readFileSync('/etc/group', 'utf8').split('\n').filter(function (l) { return l.split(':')[0] === GROUP; })[0];
        if (!line) throw new Error('no group');
        fs.chownSync(DIR, 0, Number(line.split(':')[2]));
        fs.chmodSync(DIR, parseInt('2770', 8));
    } catch (e) {
        fs.chmodSync(DIR, parseInt('777', 8));
    }
    try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch (e) { try { fs.mkdirSync(path.dirname(LOG_DIR)); fs.mkdirSync(LOG_DIR); } catch (e2) {} }
}

function run(spawn, log) {
    log = log || function (l) { console.log('coding-test: ' + l); };
    prepareDir();
    var state = { busy: false, action: null, lines: [], block: null, value: null, updated: Date.now() };
    var status = function () {
        state.updated = Date.now();
        try { writeFile(path.join(DIR, 'status.json'), JSON.stringify(state) + '\n', parseInt('644', 8)); } catch (e) { log(e.message); }
    };
    status();
    var timer = setInterval(function () {
        if (state.busy) return;
        var file = path.join(DIR, 'request'), action;
        try { action = fs.readFileSync(file, 'utf8').trim(); } catch (e) { return; }
        try { fs.unlinkSync(file); } catch (e) {}
        if (['read', 'probe', 'write5', 'write3'].indexOf(action) < 0) return;
        state.busy = true; state.action = action; state.lines = [];
        var started = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15) + 'Z';
        status();
        var s = session(spawn);
        var say = function (l) { state.lines.push(l); log(action + ': ' + l); status(); };
        act(action, s, say).then(function (r) {
            state.block = r.block; state.value = r.value;
        }, function (e) { say('failed: ' + e.message); }).then(function () {
            s.close();
            state.busy = false;
            status();
            try { fs.writeFileSync(path.join(LOG_DIR, started + '-' + action + '.txt'), state.lines.join('\n') + '\n'); } catch (e) { log(e.message); }
        });
    }, POLL_MS);
    return { stop: function () { clearInterval(timer); } };
}

if (require.main === module) {
    if (process.argv[2] !== 'run') { console.error('usage: coding_test.js run'); process.exit(2); }
    var r = run();
    process.on('SIGTERM', function () { r.stop(); process.exit(0); });
}

module.exports = { request: request, reply: reply, explain: explain, act: act, session: session, run: run, computeKey: computeKey, BYTE: BYTE, MASK: MASK };