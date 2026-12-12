// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* Reading a module's coding: every datagroup of its CAFDs; signatures over USER + TL_ID + CAF_ID. */
const crypto = require('./crypto.js');
const svk = require('./svk.js');
const { didBytes, hex2 } = require('./fsx.js');

function readDid(t, addr, did, o) {
    const d = didBytes(did);
    return t.send(addr, 0x22, d, o).then((u) => (u && u[0] === 0x62 && u[1] === d[0] && u[2] === d[1] ? Buffer.from(u.slice(3)) : null));
}
async function readPages(t, addr, layouts, o) {
    const pages = {};
    for (const lay of layouts) {
        for (const g of lay.datagroups) {
            const b = await readDid(t, addr, g.did, o);
            if (!b || b.length !== g.length) throw new Error(hex2(addr) + ' ' + g.did + ': expected ' + g.length + 'B, got ' + (b ? b.length : 0) + 'B');
            pages[g.did] = b;
        }
    }
    return pages;
}
function sysOf(lay) {
    const by = (n) => lay.datagroups.filter((g) => g.name === n)[0];
    return { tl: by('TL_ID'), caf: by('CAF_ID'), sig: by('SIGNATURE') };
}
function signedContent(lay, pages, override) {
    const s = sysOf(lay);
    const user = lay.datagroups.filter((g) => g.cls === 'USER').map((g) => (override && override[g.did]) || pages[g.did]);
    return Buffer.concat(user.concat([s.tl ? pages[s.tl.did] : Buffer.alloc(0), pages[s.caf.did]]));
}
/* A SIGNATURE the module erased (all 00, or all FF): a real one never is, its header is the modulus length. */
function isErasedSig(b) { return !!b && b.length > 0 && (b.every((x) => x === 0x00) || b.every((x) => x === 0xff)); }
/* A CAFD the service can check and write has both system datagroups. */
function hasSys(lay) { const s = sysOf(lay); return !!(s.caf && s.sig); }
/* `digest` (optional): the digest the module's signatures use, when it is not the key's own. */
function analyze(layouts, pages, ncdKey, digest) {
    return layouts.map((lay) => {
        const s = sysOf(lay), caf = pages[s.caf.did];
        return {
            cafd: lay.cafd, id: lay.id, version: lay.version,
            cafErased: svk.isErasedCaf(caf),
            sigErased: isErasedSig(pages[s.sig.did]),
            cafOk: caf.equals(svk.cafIdFor(lay.id, lay.version)),
            sigOk: !!ncdKey && crypto.verifyCafd(signedContent(lay, pages), pages[s.sig.did], ncdKey, digest)
        };
    });
}
module.exports = { readDid, readPages, sysOf, hasSys, signedContent, analyze, isErasedSig };
