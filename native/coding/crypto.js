// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const crypto = require('crypto');


// BigInt / 16-bit limb fallback for RSA (e=3 & private d)
var HAS_BIGINT = typeof BigInt === 'function';

function hexToLimbs(h) {
    var clean = h.length % 4 ? ('0000' + h).slice(-Math.ceil(h.length / 4) * 4) : h;
    var limbs = [];
    for (var i = clean.length; i > 0; i -= 4) limbs.push(parseInt(clean.slice(i - 4, i), 16));
    while (limbs.length > 1 && limbs[limbs.length - 1] === 0) limbs.pop();
    return limbs;
}
function hexToBig(h) {
    if (HAS_BIGINT) return BigInt('0x' + h);
    return hexToLimbs(h);
}
function bytesLEToBig(buf) {
    var h = '';
    for (var i = buf.length - 1; i >= 0; i--) h += ('0' + buf[i].toString(16)).slice(-2);
    return hexToBig(h || '00');
}
function bigToBytesLE(v, len) {
    var out = Buffer.alloc(len);
    if (HAS_BIGINT) {
        var x = v;
        for (var i = 0; i < len; i++) { out[i] = Number(x & BigInt(0xff)); x >>= BigInt(8); }
        return out;
    }
    for (var j = 0; j < v.length && j * 2 < len; j++) {
        out[j * 2] = v[j] & 0xff;
        if (j * 2 + 1 < len) out[j * 2 + 1] = (v[j] >> 8) & 0xff;
    }
    return out;
}
function bnCmp(a, b) {
    if (a.length !== b.length) return a.length > b.length ? 1 : -1;
    for (var i = a.length - 1; i >= 0; i--) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
    return 0;
}
function bnSub(a, b) {
    var out = new Array(a.length), borrow = 0;
    for (var i = 0; i < a.length; i++) {
        var d = a[i] - (b[i] || 0) - borrow;
        if (d < 0) { d += 0x10000; borrow = 1; } else borrow = 0;
        out[i] = d;
    }
    while (out.length > 1 && out[out.length - 1] === 0) out.pop();
    return out;
}
function bnMulMod(a, b, m) {
    var prod = new Array(a.length + b.length).fill(0);
    for (var i = 0; i < a.length; i++) {
        var carry = 0;
        for (var j = 0; j < b.length; j++) {
            var v = prod[i + j] + a[i] * b[j] + carry;
            prod[i + j] = v & 0xffff;
            carry = v >>> 16;
        }
        prod[i + b.length] = carry;
    }
    var rem = [0];
    for (var k = prod.length - 1; k >= 0; k--) {
        for (var bit = 15; bit >= 0; bit--) {
            var c = (prod[k] >>> bit) & 1;
            for (var r = 0; r < rem.length; r++) {
                var nv = (rem[r] << 1) | c;
                rem[r] = nv & 0xffff;
                c = nv >>> 16;
            }
            if (c) rem.push(c);
            if (bnCmp(rem, m) >= 0) rem = bnSub(rem, m);
        }
    }
    return rem;
}
/* Without BigInt (the MGU's node 8) the power goes through OpenSSL: a DH
 * object with prime = the modulus, generator = the base and private key =
 * the exponent computes base^exp mod modulus (BN_mod_exp_mont; the modulus
 * of an RSA key is odd). The limb code below gives the same answer but takes
 * seconds per 1024-bit private power on the unit (about 4 s, 29 s at 2048
 * bits), too slow between a 27 01 seed and its 27 02 key. OpenSSL is used
 * after a self-test against the limb code; when the self-test fails, or one
 * call throws, the limb code answers. */
function limbsToBE(a, len) {
    var out = Buffer.alloc(len === undefined ? a.length * 2 : len);
    for (var i = 0; i < a.length; i++) {
        var p = out.length - 2 * (i + 1);
        if (p + 1 >= 0) out[p + 1] = a[i] & 0xff;
        if (p >= 0) out[p] = (a[i] >>> 8) & 0xff;
    }
    return out;
}
function beToLimbs(b) {
    var limbs = [];
    for (var i = b.length; i > 0; i -= 2) limbs.push(b[i - 1] | (i >= 2 ? b[i - 2] << 8 : 0));
    while (limbs.length > 1 && limbs[limbs.length - 1] === 0) limbs.pop();
    return limbs.length ? limbs : [0];
}
function opensslPow(base, exp, mod) {
    var dh = crypto.createDiffieHellman(limbsToBE(mod), limbsToBE(base));
    dh.setPrivateKey(limbsToBE(exp));
    return beToLimbs(dh.generateKeys());
}
var engine = null;
function selfTest() {
    try {
        var n = Buffer.concat([crypto.createHash('sha512').update('coding pow self-test 1').digest(),
            crypto.createHash('sha512').update('coding pow self-test 2').digest()]);
        n[0] |= 0x80;
        n[n.length - 1] |= 1;
        var mod = beToLimbs(n), x = beToLimbs(crypto.createHash('sha256').update('coding pow self-test x').digest());
        var e = [1, 1]; // 0x10001
        return limbsToBE(opensslPow(x, e, mod), 128).equals(limbsToBE(limbPow(x, e, mod), 128));
    } catch (err) {
        return false;
    }
}
function powEngine() {
    if (HAS_BIGINT) return 'bigint';
    if (engine === null) engine = selfTest() ? 'openssl' : 'limbs';
    return engine;
}
function modPow(base, exp, mod) {
    if (HAS_BIGINT) {
        var res = BigInt(1), b = base % mod, e = exp;
        while (e > BigInt(0)) {
            if (e & BigInt(1)) res = (res * b) % mod;
            e >>= BigInt(1);
            b = (b * b) % mod;
        }
        return res;
    }
    if (powEngine() === 'openssl') {
        try {
            return opensslPow(base, exp, mod);
        } catch (err) {
            // this call only: the limb code answers
        }
    }
    return limbPow(base, exp, mod);
}
function limbPow(base, exp, mod) {
    var resArr = [1], bArr = bnMulMod(base, [1], mod);
    for (var i = 0; i < exp.length; i++) {
        for (var bit = 0; bit < 16; bit++) {
            if (i === exp.length - 1 && (exp[i] >>> bit) === 0) break;
            if ((exp[i] >>> bit) & 1) resArr = bnMulMod(resArr, bArr, mod);
            bArr = bnMulMod(bArr, bArr, mod);
        }
    }
    return resArr;
}
function wordSwap(buf) {
    var out = Buffer.alloc(buf.length);
    for (var i = 0; i < buf.length; i += 4) {
        out[i] = buf[i + 3]; out[i + 1] = buf[i + 2];
        out[i + 2] = buf[i + 1]; out[i + 3] = buf[i];
    }
    return out;
}

// BMWSigVerify (CAFD & L3). `digestAlg` (optional) overrides the key's own digest (keyObj.digest, else sha256).
function signCafd(contentBuf, keyObj, digestAlg) {
    var alg = digestAlg || keyObj.digest || 'sha256';
    var digest = crypto.createHash(alg).update(contentBuf).digest();
    var n = hexToBig(keyObj.modulus_hex);
    var d = hexToBig(keyObj.private_exponent_hex);
    var modLen = keyObj.modulus_hex.length / 2;
    var s = modPow(bytesLEToBig(digest), d, n);
    var sig = wordSwap(bigToBytesLE(s, modLen));
    var hdr = Buffer.alloc(4);
    hdr.writeUInt32BE(modLen / 4, 0);
    return Buffer.concat([hdr, sig]);
}

function verifyCafd(contentBuf, sigPage, keyObj, digestAlg) {
    var modLen = keyObj.modulus_hex.length / 2;
    if (!sigPage || sigPage.length < 4 + modLen) return false;
    if (sigPage.readUInt32BE(0) !== modLen / 4) return false;
    var alg = digestAlg || keyObj.digest || 'sha256';
    var digest = crypto.createHash(alg).update(contentBuf).digest();
    var n = hexToBig(keyObj.modulus_hex);
    var e = hexToBig(Number(keyObj.public_exponent || 3).toString(16));
    var s = bytesLEToBig(wordSwap(sigPage.slice(4, 4 + modLen)));
    var rec = bigToBytesLE(modPow(s, e, n), modLen);
    return rec.slice(0, digest.length).equals(digest) && rec.slice(digest.length).every(function (b) { return b === 0; });
}

function signL3Seed(seedBuf, l3KeyObj, btldHex, userId) {
    var block = Buffer.alloc(16);
    block.writeUInt32BE((userId || 0) >>> 0, 0);
    Buffer.from(btldHex, 'hex').copy(block, 4);
    seedBuf.copy(block, 8);
    var alg = l3KeyObj.digest || 'sha256';
    var digest = crypto.createHash(alg).update(block).digest();
    var n = hexToBig(l3KeyObj.modulus_hex);
    var d = hexToBig(l3KeyObj.private_exponent_hex);
    var modLen = l3KeyObj.modulus_hex.length / 2;
    var s = modPow(bytesLEToBig(digest), d, n);
    var hdr = Buffer.alloc(4);
    hdr.writeUInt32BE(modLen / 4, 0);
    return Buffer.concat([hdr, wordSwap(bigToBytesLE(s, modLen))]);
}

/* tests: one power by a named engine, on hex numbers (big-endian, as long as the modulus) */
function powHex(baseHex, expHex, modHex, how) {
    var b = hexToLimbs(baseHex), e = hexToLimbs(expHex), m = hexToLimbs(modHex);
    var r = how === 'openssl' ? opensslPow(b, e, m) : limbPow(b, e, m);
    return limbsToBE(r, Math.ceil(modHex.length / 2)).toString('hex');
}
function resetEngine() { engine = null; }

module.exports = { signCafd, verifyCafd, signL3Seed, HAS_BIGINT, powEngine, _powHex: powHex, _resetEngine: resetEngine };
