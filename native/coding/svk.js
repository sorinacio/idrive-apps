// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* SVK (22 F1 01): ... u16 entry count at offset 2 ..., 8-byte entries at the end: class | id(4) | main.sub.patch */
const CLASS_CAFD = 0x05, CLASS_BTLD = 0x06;
function version(e) { return [e[5], e[6], e[7]].map((x) => ('00' + x).slice(-3)).join('_'); }
function parseSvk(buf) {
    if (!buf || buf.length < 12) return null;
    const n = buf.readUInt16BE(2), start = buf.length - 8 * n;
    if (n === 0 || start < 4) return null;
    const entries = [];
    for (let i = 0; i < n; i++) {
        const e = buf.slice(start + 8 * i, start + 8 * i + 8);
        entries.push({ cls: e[0], id: e.slice(1, 5).toString('hex').toUpperCase(), version: version(e), raw: Buffer.from(e) });
    }
    const btld = entries.filter((e) => e.cls === CLASS_BTLD)[0];
    return { entries, btld: btld ? btld.id : null, cafds: entries.filter((e) => e.cls === CLASS_CAFD) };
}
function cafIdFor(id, ver) {
    return Buffer.concat([Buffer.from([CLASS_CAFD]), Buffer.from(id, 'hex'), Buffer.from(ver.split('_').map((x) => parseInt(x, 10)))]);
}
function isErasedCaf(b) { return !!b && b.length === 8 && b[0] === CLASS_CAFD && b.slice(1).every((x) => x === 0xff); }
module.exports = { parseSvk, cafIdFor, isErasedCaf, CLASS_CAFD, CLASS_BTLD };
