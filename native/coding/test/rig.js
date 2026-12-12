// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* A runner on a fake car in a temporary root, for test_runner.js and test_tool.js. */
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeDb } = require('./fixture_db.js');
const { createCar } = require('./fake_car.js');
const { paths } = require('../paths.js');
const { createRunner } = require('../runner.js');

/* An hmictl that starts but never answers: every module reads as gone. */
function deadChild() {
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stdin = { write() {}, end() {} };
    c.kill = () => {};
    return c;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function until(fn, ms) {
    const end = Date.now() + (ms || 10000);
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out waiting');
        await sleep(3);
    }
}

function setup(o) {
    o = o || {};
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-root-'));
    const p = paths({ CODING_ROOT: root, CODING_RUN: path.join(root, 'run'), CODING_LOCK: path.join(root, 'lock'), CODING_GROUP: '' });
    const fx = makeDb(p.db);
    const mods = fx.car(o.car);
    const car = createCar(mods);
    fs.mkdirSync(p.run);
    const journal = [];
    const box = { spawns: 0, dead: false };
    const spawn = function () { box.spawns++; return box.dead ? deadChild() : car.spawn.apply(null, arguments); };
    const make = () => createRunner({ p, spawn, journal: (l) => journal.push(l), onIdle: o.onIdle, bootId: o.bootId, stopping: o.stopping,
        resetOpts: { pollMs: 1, waitMs: 3000 }, scanOpts: { from: 0x3f, to: 0x64, timeoutMs: 40 }, replyMs: 40 });
    const r = make();
    const ask = (req) => {
        const tmp = path.join(p.run, 'request.app.tmp');
        fs.writeFileSync(tmp, typeof req === 'string' ? req : JSON.stringify(req));
        fs.renameSync(tmp, path.join(p.run, 'request'));
    };
    const status = () => JSON.parse(fs.readFileSync(path.join(p.run, 'status.json')));
    /* status.json while a job rewrites it: a read can meet the rename on Windows. */
    const peek = () => { try { return status(); } catch (e) { return null; } };
    return { root, p, fx, mods, car, r, make, ask, status, peek, journal, box };
}
module.exports = { setup, deadChild, sleep, until };
