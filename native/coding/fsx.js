// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    mkdirp(path.dirname(dir));
    try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}
/* Safe in a directory other users can write (the run dir): the tmp is a fresh random name opened O_EXCL, which never
 * follows a planted link, and its mode is set on the fd, not by name. The rename replaces a planted name, not its target. */
function writeJson(file, obj, mode) {
    mode = mode || 0o644;
    mkdirp(path.dirname(file));
    const tmp = path.join(path.dirname(file), path.basename(file) + '.' + process.pid + '.' + nodeCrypto.randomBytes(6).toString('hex') + '.tmp');
    const data = Buffer.from(JSON.stringify(obj) + '\n');
    let fd = null, made = false;
    try {
        fd = fs.openSync(tmp, 'wx', mode);
        made = true;
        fs.fchmodSync(fd, mode);
        for (let off = 0; off < data.length;) off += fs.writeSync(fd, data, off, data.length - off);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tmp, file);
    } catch (e) {
        if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { /* already failing */ } }
        if (made) { try { fs.unlinkSync(tmp); } catch (e2) { /* best effort */ } }
        throw e;
    }
}
function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback === undefined ? null : fallback; }
}
function hex(b) { return Array.prototype.map.call(b, (x) => ('0' + x.toString(16).toUpperCase()).slice(-2)).join(' '); }
function hex2(n) { return ('0' + n.toString(16).toUpperCase()).slice(-2); }
function didBytes(d) { const v = parseInt(d, 16); return [(v >> 8) & 0xff, v & 0xff]; }
function stamp(d) { return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '').slice(0, 15) + 'Z'; }
module.exports = { mkdirp, writeJson, readJson, hex, hex2, didBytes, stamp };
