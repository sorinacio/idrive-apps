// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* BMW's font for FullView: the head unit's BMWTARG.ttf, which the app
 * cannot read on BMW's partition (dataro1/dataro2: drwxrwx---
 * sps_8000:mgu_data), copied to DIR/BMWTARG.ttf, where it can.
 *
 * SOURCES are tried in order and the first that reads (a regular file, not
 * empty) is taken: P18_23w44 keeps it in dataro1 and its dataro2 is empty
 * (the list waze-on-cluster's patchd used, git show 335ac2b). DIR is made a
 * folder of this process's user (root on the unit), 0755: a symlink or file
 * planted there is removed, a folder of another user is moved aside, as
 * /dev/shm is anyone's to write in. The copy is written as a new file in
 * DIR (O_EXCL, 0644) and renamed over BMWTARG.ttf, so the app never reads
 * half of one, and only when BMWTARG.ttf is missing or differs (its size or
 * its bytes); its mode is set back to 0644 otherwise. /dev/shm is emptied
 * at every start of the head unit, so this runs at every start.
 *
 * Node 8 on the unit. No dependencies.
 */
var fs = require('fs');
var path = require('path');
var localConf = require('./local_conf.js');

var SOURCES = ['/mnt/dataro/dataro1/hmi/common/font/BMWTARG.ttf', '/mnt/dataro/dataro2/hmi/common/font/BMWTARG.ttf'];
var DIR = '/dev/shm/fullview';
var NAME = 'BMWTARG.ttf';

/* DIR as a folder of ours, 0755. Throws when it cannot be. */
function ensureDir(dir) {
    var me = process.getuid ? process.getuid() : 0, st = null;
    try { st = fs.lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (st && !st.isDirectory()) {
        fs.unlinkSync(dir);
        st = null;
    } else if (st && st.uid !== me) {
        fs.renameSync(dir, dir + '.bad.' + Date.now());
        st = null;
    }
    if (!st) {
        try { fs.mkdirSync(dir, 493 /* 0755 */); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        st = fs.lstatSync(dir);
    }
    if (!st.isDirectory() || st.uid !== me) throw new Error(dir + ' is not a folder of uid ' + me);
    if ((st.mode & 4095) !== 493) fs.chmodSync(dir, 493);
}

/* The first of sources that reads: { from, data }, else { why: [...] }. */
function readFirst(sources) {
    var why = [];
    for (var i = 0; i < sources.length; i++) {
        var from = sources[i];
        try {
            if (!fs.statSync(from).isFile()) { why.push(from + ': not a file'); continue; }
            var data = fs.readFileSync(from);
            if (!data.length) { why.push(from + ': empty'); continue; }
            return { from: from, data: data };
        } catch (e) {
            why.push(from + ': ' + (e.code || e.message));
        }
    }
    return { why: why };
}

/* One try. { ok: true, from, to, size, copied } or { ok: false, why }. */
function copy(o) {
    o = o || {};
    var sources = o.sources || SOURCES, dir = o.dir || DIR;
    var src = readFirst(sources);
    if (!src.data) return { ok: false, why: src.why.join('; ') };
    var to = path.join(dir, NAME);
    try {
        ensureDir(dir);
        localConf.dropStaleTmp(to);
        var st = null, same = false;
        try { st = fs.lstatSync(to); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (st && st.isFile() && st.size === src.data.length) same = fs.readFileSync(to).equals(src.data);
        if (same) {
            if ((st.mode & 4095) !== 420) fs.chmodSync(to, 420);
            return { ok: true, from: src.from, to: to, size: src.data.length, copied: false };
        }
        localConf.writeAtomic(to, src.data, 420 /* 0644 */);
        return { ok: true, from: src.from, to: to, size: src.data.length, copied: true };
    } catch (e) {
        return { ok: false, why: to + ': ' + (e.code ? e.code + ' ' : '') + e.message };
    }
}

/* copy() now and, while it fails, every retryMs until windowMs have passed
 * since the first try (dataro may be mounted late in a start). log gets
 * one line per outcome: the copy, a reason it cannot be made yet (again
 * only when the reason changes), giving up. done(result) at the end. */
function copyWithRetries(o, log, done) {
    var retryMs = o.retryMs, windowMs = o.windowMs, start = Date.now(), lastWhy = null;
    (function attempt() {
        var r = copy(o);
        if (r.ok) {
            log(r.copied ? 'BMW font: ' + r.from + ' (' + r.size + ' bytes) copied to ' + r.to
                : 'BMW font: ' + r.to + ' is ' + r.from + ' already');
            done(r);
            return;
        }
        if (Date.now() - start + retryMs > windowMs) {
            log('BMW font not copied: ' + r.why + '; gave up after ' + Math.round((Date.now() - start) / 1000) +
                ' s, FullView has no BMW font until the next head-unit start');
            done(r);
            return;
        }
        if (r.why !== lastWhy) {
            log('BMW font not readable yet (' + r.why + '); trying again every ' + Math.round(retryMs / 1000) + ' s for up to ' +
                Math.round(windowMs / 1000) + ' s');
            lastWhy = r.why;
        }
        setTimeout(attempt, retryMs);
    })();
}

module.exports = { SOURCES: SOURCES, DIR: DIR, NAME: NAME, ensureDir: ensureDir, readFirst: readFirst, copy: copy,
    copyWithRetries: copyWithRetries };
