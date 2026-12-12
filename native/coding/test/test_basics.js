// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const nodeCrypto = require('crypto');
const { test, done, eq, ok } = require('./t.js');
const crypto = require('../crypto.js');
const svk = require('../svk.js');
const fields = require('../fields.js');
const policy = require('../policy.js');
const fsx = require('../fsx.js');
const { key } = require('./fixed_keys.js');

/* the BDC's SVK read on 2026-12-11 before any coding (14:59Z probe) */
const BDC_SVK = Buffer.from('010100162504288a001b010000100000000100004159' + '0d0100' +
    '020000415bffffff020000415cffffff0200000f2bffffff0200000f2dffffff0200001f7effffff0200000f30ffffff02000045' +
    '18ffffff0200000f2fffffff0200000f37ffffff0200000f32ffffff0200004516ffffff0200004517ffffff0600005f9e8e0b14' +
    '0800005f9f8e0b14050000' + '44ed0822f1' + '0500004694103b04050000' + '51dd114a07' + '05000056650d54cb' +
    '0500007083208e02' + '05000017bdcb4602' + '0500001df8104700', 'hex');

(async () => {
    const k = key('other');
    await test('sign then verify a CAFD; a changed byte fails', () => {
        const content = nodeCrypto.randomBytes(300);
        const sig = crypto.signCafd(content, k);
        eq(sig.length, 132);
        eq(sig.readUInt32BE(0), 32);
        ok(crypto.verifyCafd(content, sig, k));
        content[5] ^= 1;
        ok(!crypto.verifyCafd(content, sig, k));
    });
    await test('F3: a digest given to sign and verify overrides the key\'s own; without one the key\'s own is used', () => {
        const content = nodeCrypto.randomBytes(100);
        const md5 = crypto.signCafd(content, k, 'md5');
        ok(crypto.verifyCafd(content, md5, k, 'md5'));
        ok(!crypto.verifyCafd(content, md5, k), 'the key says sha256');
        ok(crypto.verifyCafd(content, md5, Object.assign({}, k, { digest: 'md5' })));
        eq(crypto.signCafd(content, k), crypto.signCafd(content, k, 'sha256'));
        ok(!crypto.verifyCafd(content, crypto.signCafd(content, k), k, 'sha1'));
    });
    await test('L3 key verifies as a signature over userId|BTLD|seed', () => {
        const seed = nodeCrypto.randomBytes(8);
        const blk = Buffer.alloc(16); Buffer.from('00005F9E', 'hex').copy(blk, 4); seed.copy(blk, 8);
        ok(crypto.verifyCafd(blk, crypto.signL3Seed(seed, k, '00005F9E', 0), k));
    });
    await test('RSA power: OpenSSL (through DH) and the 16-bit limb code give the same answer', () => {
        const x = nodeCrypto.createHash('sha256').update('x').digest('hex');
        const a = crypto._powHex(x, k.private_exponent_hex, k.modulus_hex, 'openssl');
        eq(a, crypto._powHex(x, k.private_exponent_hex, k.modulus_hex, 'limbs'));
        eq(crypto._powHex(a, '03', k.modulus_hex, 'openssl'), crypto._powHex(a, '03', k.modulus_hex, 'limbs'));
        eq(crypto._powHex(a, '03', k.modulus_hex, 'openssl').replace(/^0+/, ''), x.replace(/^0+/, ''), 'x^d^3 = x');
    });
    await test('RSA power engine: BigInt when there is one, else OpenSSL after its self-test', () => {
        eq(crypto.powEngine(), crypto.HAS_BIGINT ? 'bigint' : 'openssl');
    });
    await test('RSA power engine: OpenSSL failing or wrong → the limb code, and signatures stay right', () => {
        if (crypto.HAS_BIGINT) return;
        const real = nodeCrypto.createDiffieHellman;
        const content = nodeCrypto.randomBytes(64);
        const good = crypto.signCafd(content, k);
        try {
            nodeCrypto.createDiffieHellman = () => { throw new Error('no DH'); };
            crypto._resetEngine();
            eq(crypto.powEngine(), 'limbs');
            eq(crypto.signCafd(content, k), good);
            nodeCrypto.createDiffieHellman = function () {
                const dh = real.apply(nodeCrypto, arguments);
                return { setPrivateKey: (b) => dh.setPrivateKey(b), generateKeys: () => { const o = dh.generateKeys(); o[o.length - 1] ^= 1; return o; } };
            };
            crypto._resetEngine();
            eq(crypto.powEngine(), 'limbs', 'a wrong self-test answer');
            eq(crypto.signCafd(content, k), good);
        } finally {
            nodeCrypto.createDiffieHellman = real;
            crypto._resetEngine();
        }
        eq(crypto.powEngine(), 'openssl');
        eq(crypto.signCafd(content, k), good);
    });
    await test('RSA power engine: one OpenSSL call that throws falls back to the limb code for that call', () => {
        if (crypto.HAS_BIGINT) return;
        const real = nodeCrypto.createDiffieHellman;
        const content = nodeCrypto.randomBytes(64);
        const good = crypto.signCafd(content, k);
        eq(crypto.powEngine(), 'openssl');
        try {
            nodeCrypto.createDiffieHellman = () => { throw new Error('refused this one'); };
            eq(crypto.signCafd(content, k), good);
            ok(crypto.verifyCafd(content, good, k));
        } finally {
            nodeCrypto.createDiffieHellman = real;
        }
    });
    await test('SVK of the BDC: BTLD and the 7 CAFDs', () => {
        const s = svk.parseSvk(BDC_SVK);
        eq(s.btld, '00005F9E');
        eq(s.cafds.map((c) => c.id + '/' + c.version), ['000044ED/008_034_241', '00004694/016_059_004', '000051DD/017_074_007',
            '00005665/013_084_203', '00007083/032_142_002', '000017BD/203_070_002', '00001DF8/016_071_000']);
        eq(svk.cafIdFor('00007083', '032_142_002').toString('hex'), '0500007083208e02');
        ok(svk.isErasedCaf(Buffer.from('05ffffffffffffff', 'hex')));
        ok(!svk.isErasedCaf(Buffer.from('0500007083208e02', 'hex')));
        eq(svk.parseSvk(Buffer.from('0101', 'hex')), null);
    });
    await test('fields: masked byte and multi-byte values', () => {
        const page = Buffer.from('7fff060a100a0ac92228c70000a80900', 'hex');
        const f = { start: 14, end: 14, mask: 3 };
        eq(fields.fieldValue(page, f), '01');
        eq(fields.withField(page, f, '02')[14], 0x0a);
        eq(fields.fieldValue(page, { start: 14, end: 14, mask: 12 }), '02');
        eq(fields.fieldValue(page, { start: 0, end: 1, mask: 255 }), '7FFF');
        eq(fields.withField(page, { start: 0, end: 1, mask: 255 }, '0002').slice(0, 2).toString('hex'), '0002');
        let threw = false;
        try { fields.withField(page, f, '04'); } catch (e) { threw = true; }
        ok(threw, 'a value wider than the mask is refused');
    });
    await test('critical modules', () => {
        ok(policy.isCritical('DSC_02') && policy.isCritical('ACSM5') && policy.isCritical(null) && policy.isCritical(''));
        ok(!policy.isCritical('BDC_BODY3') && !policy.isCritical('HU_MGU'));
    });
    await test('fsx helpers', () => {
        eq(fsx.hex(Buffer.from([0x62, 0x30])), '62 30');
        eq(fsx.hex2(10), '0A');
        eq(fsx.didBytes('3070'), [0x30, 0x70]);
        eq(fsx.stamp(new Date(Date.UTC(2026, 11, 12, 10, 15, 0))), '20261212T101500Z');
    });
    done();
})();
