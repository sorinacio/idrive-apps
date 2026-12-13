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
/* The file replaced whole: a fresh tmp beside it (O_EXCL, which never follows a planted link), owner and mode set on
 * the fd, fsync, rename. On any failure the old file stays and the tmp goes. o: {mode, uid, gid} (owner only with both). */
function writeAtomic(file, data, o) {
    o = o || {};
    const mode = o.mode === undefined ? 0o644 : o.mode;
    const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.' + nodeCrypto.randomBytes(6).toString('hex') + '.tmp');
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    let fd = null, made = false;
    try {
        fd = fs.openSync(tmp, 'wx', mode);
        made = true;
        if (o.uid !== undefined && o.gid !== undefined) fs.fchownSync(fd, o.uid, o.gid);
        fs.fchmodSync(fd, mode);
        for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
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
function writeJson(file, obj, mode) {
    mkdirp(path.dirname(file));
    writeAtomic(file, JSON.stringify(obj) + '\n', { mode: mode || 0o644 });
}
function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback === undefined ? null : fallback; }
}
module.exports = { mkdirp, writeAtomic, writeJson, readJson };
