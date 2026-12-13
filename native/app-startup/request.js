// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The app writes <run>/request (JSON {id, action, args}, by rename). The run dir is writable by every app's group, so
 * nothing in it is trusted: a request is claimed by rename, read only as a regular file of 64 KiB or less, never through
 * a link, never blocking on a FIFO, and removed. */
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');

const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_REQUEST = 64 * 1024;
const ACTIONS = ['autostart', 'memory', 'memory_default'];

function parseRequest(text) {
    let req;
    try { req = JSON.parse(text); } catch (e) { return { why: 'not JSON' }; }
    if (!req || typeof req !== 'object' || Array.isArray(req)) return { why: 'not an object' };
    if (typeof req.id !== 'string' || !ID.test(req.id)) return { why: 'bad id' };
    if (ACTIONS.indexOf(req.action) < 0) return { id: req.id, why: 'unknown action' };
    const args = req.args && typeof req.args === 'object' && !Array.isArray(req.args) ? req.args : {};
    return { req: { id: req.id, action: req.action, args } };
}
/* Removes a name in the run dir, whatever it is; what cannot be removed is moved out of the way. */
function discard(f) {
    try { fs.unlinkSync(f); return; } catch (e) { if (e.code === 'ENOENT') return; }
    try { fs.rmdirSync(f); return; } catch (e) { /* not empty */ }
    try { fs.renameSync(f, f + '.' + nodeCrypto.randomBytes(4).toString('hex') + '.bad'); } catch (e) { /* nothing more to try */ }
}
function claim(run) {
    const file = path.join(run, 'request');
    const work = path.join(run, 'request.' + process.pid + '.work');
    try {
        fs.renameSync(file, work);
    } catch (e) {
        if (e.code === 'ENOENT') return null;
        discard(work);
        try { fs.renameSync(file, work); } catch (e2) {
            if (e2.code === 'ENOENT') return null;
            discard(file);
            return { why: 'it cannot be claimed' };
        }
    }
    let fd = null, text = null;
    try {
        fd = fs.openSync(work, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const s = fs.fstatSync(fd);
        if (s.isFile() && s.size <= MAX_REQUEST) {
            const buf = Buffer.alloc(MAX_REQUEST + 1);
            let n = 0;
            for (;;) {
                const k = fs.readSync(fd, buf, n, buf.length - n, null);
                if (k <= 0) break;
                n += k;
                if (n >= buf.length) break;
            }
            if (n <= MAX_REQUEST) text = buf.slice(0, n).toString('utf8');
        }
    } catch (e) {
        text = null;
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* closed */ } }
        discard(work);
    }
    return text === null ? { why: 'not a regular file of 64 KiB or less' } : { text };
}
module.exports = { ID, ACTIONS, parseRequest, claim, discard };
