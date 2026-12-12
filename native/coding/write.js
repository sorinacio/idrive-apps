// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* A module written whole, the way PSdZ codes it: the module erases every CAFD's CAF_ID and SIGNATURE and its
 * CPS on the first coding write and refuses 31 01 0F 01 (7F 31 22) until every CAFD is complete again. */
const crypto = require('./crypto.js');
const { sysOf } = require('./module.js');
const { didBytes, hex } = require('./fsx.js');

class CodingError extends Error {
    constructor(message, stage, wrote, code) {
        super(message);
        this.stage = stage;
        this.wrote = wrote;
        this.code = code || null;
    }
}

function validatePlan(plan) {
    const bad = (m) => { throw new CodingError(m, 'plan', false); };
    if (!plan || !Buffer.isBuffer(plan.cps) || plan.cps.length !== 7) bad('CPS must be a 7-byte buffer');
    if (!plan.l3) bad('plan has no L3 key');
    if (!plan.btld) bad('plan has no BTLD');
    if (!plan.cafds || !plan.cafds.length) bad('plan has no CAFD');
    for (const c of plan.cafds) {
        const s = sysOf(c.layout);
        if (!s.caf) bad('CAFD ' + c.layout.cafd + ' has no CAF_ID datagroup');
        if (!s.sig) bad('CAFD ' + c.layout.cafd + ' has no SIGNATURE datagroup');
        const gs = c.layout.datagroups.filter((g) => g.cls === 'USER').concat([s.tl, s.caf, s.sig].filter(Boolean));
        for (const g of gs) {
            const p = c.pages && c.pages[g.did];
            if (!Buffer.isBuffer(p)) bad('CAFD ' + c.layout.cafd + ' datagroup ' + g.did + ' has no page');
            if (p.length !== g.length) bad('CAFD ' + c.layout.cafd + ' datagroup ' + g.did + ' page is ' + p.length + ' bytes, expected ' + g.length);
        }
    }
}

async function writeWhole(t, plan, log) {
    validatePlan(plan);
    const o = { src: plan.src };
    const a = plan.addr;
    let wrote = false;
    async function step(sid, data, label) {
        log('-> ' + label);
        const u = await t.send(a, sid, data, o);
        log('<- ' + (u ? hex(u) : '(none)'));
        return u;
    }
    function expect(u, first, stage, what) {
        if (u && u[0] === first) return u;
        const refused = !wrote && (stage === 'session' || stage === 'security');
        throw new CodingError(what + (u ? ' refused (' + hex(u) + ')' : ' not answered'), stage, wrote, refused ? 'REFUSED' : null);
    }
    expect(await step(0x10, [0x03], '10 03 extended session'), 0x50, 'session', 'extended session');
    expect(await step(0x10, [0x41], '10 41 coding session'), 0x50, 'session', 'coding session');
    const r27 = expect(await step(0x27, [0x01, 0, 0, 0, 0], '27 01 seed'), 0x67, 'security', 'seed request');
    const seed = r27.slice(2, 10);
    if (seed.length < 8) throw new CodingError('short seed', 'security', false, 'REFUSED');
    if (!seed.every((b) => b === 0)) {
        const k = crypto.signL3Seed(seed, plan.l3, plan.btld, 0);
        expect(await step(0x27, [0x02].concat(Array.prototype.slice.call(k)), '27 02 L3 key'), 0x67, 'security', 'L3 key');
    }
    for (const c of plan.cafds) {
        const s = sysOf(c.layout);
        const order = c.layout.datagroups.filter((g) => g.cls === 'USER').concat([s.tl, s.caf, s.sig].filter(Boolean));
        for (const g of order) {
            wrote = true;
            const u = await t.send(a, 0x2e, didBytes(g.did).concat(Array.prototype.slice.call(c.pages[g.did])), o);
            if (!u || u[0] !== 0x6e) throw new CodingError('write ' + g.did + (u ? ' refused (' + hex(u) + ')' : ' not answered'), 'write', true);
        }
        log('wrote ' + order.length + ' datagroups of ' + c.layout.cafd);
    }
    const r31 = expect(await step(0x31, [0x01, 0x0f, 0x01], '31 01 0F 01 CheckCodingSignature'), 0x71, 'check', 'CheckCodingSignature');
    if (r31.slice(4).some((b) => b !== 0)) throw new CodingError('CheckCodingSignature status ' + hex(r31.slice(4)), 'check', true);
    expect(await step(0x2e, [0x37, 0xfe].concat(Array.prototype.slice.call(plan.cps)), '2E 37 FE CPS'), 0x6e, 'cps', 'CPS write');
    const back = await step(0x22, [0x37, 0xfe], '22 37 FE CPS read back');
    if (!back || back[0] !== 0x62 || !Buffer.from(back.slice(3)).equals(plan.cps)) {
        throw new CodingError('CPS reads back ' + (back ? hex(back) : 'nothing'), 'cps', true);
    }
    await step(0x10, [0x01], '10 01 default session');
}

/* Runs only after writeWhole succeeded (CheckCodingSignature passed and the CPS was written), so a restart
 * failure never means the coding is incomplete and never calls for a restore; that is why its errors carry
 * wrote: false. The module counts as back only after it went silent once, or after graceMs since the 11 01 answer. */
async function resetModule(t, addr, o, log) {
    o = o || {};
    const pollMs = o.pollMs === undefined ? 1000 : o.pollMs, waitMs = o.waitMs === undefined ? 90000 : o.waitMs;
    const graceMs = o.graceMs === undefined ? 5000 : o.graceMs;
    const start = Date.now();
    await t.send(addr, 0x10, [0x03], { src: o.src });
    const u = await t.send(addr, 0x11, [0x01], { src: o.src });
    const resetAt = Date.now();
    log('<- 11 01: ' + (u ? hex(u) : '(none)'));
    if (u && u[0] === 0x7f) throw new CodingError('ECUReset refused (' + hex(u) + ')', 'reset', false);
    let silent = false;
    for (;;) {
        await new Promise((r) => setTimeout(r, pollMs));
        const v = await t.send(addr, 0x22, [0xf1, 0x86], { src: o.src, timeoutMs: 800 });
        if (!v) silent = true;
        else if (v[0] === 0x62 && (silent || Date.now() - resetAt >= graceMs)) { log('module answers again after ' + (Date.now() - start) + ' ms'); return; }
        if (Date.now() - start > waitMs) throw new CodingError('module did not answer within ' + waitMs + ' ms after the restart', 'reset', false);
    }
}
module.exports = { writeWhole, resetModule, CodingError };
