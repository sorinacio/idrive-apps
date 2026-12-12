// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* fsx.writeJson in a directory other users can write: a fresh random tmp opened O_EXCL, its mode set on the fd. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const nodeCrypto = require('crypto');
const { test, done, eq, ok } = require('./t.js');
const { writeJson, readJson } = require('../fsx.js');

const WIN = process.platform === 'win32';
function skip(name, why) { console.log('skip ' + name + ' (' + why + ')'); }
function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'coding-fsx-')); }
/* Records every fs.openSync while fn runs. */
function opens(fn) {
    const real = fs.openSync, seen = [];
    fs.openSync = function (f, flags) { seen.push([String(f), flags]); return real.apply(fs, arguments); };
    try { fn(); } finally { fs.openSync = real; }
    return seen;
}

(async () => {
    await test('writeJson writes the object, and leaves no tmp behind', () => {
        const dir = tmpdir(), file = path.join(dir, 'status.json');
        writeJson(file, { a: 1 }, 0o644);
        writeJson(file, { a: 2 });
        eq(readJson(file), { a: 2 });
        eq(fs.readFileSync(file, 'utf8'), '{"a":2}\n');
        eq(fs.readdirSync(dir), ['status.json']);
    });
    await test('writeJson uses a fresh random tmp name, opened exclusively', () => {
        const dir = tmpdir(), file = path.join(dir, 'status.json');
        const seen = opens(() => { writeJson(file, { a: 1 }, 0o644); writeJson(file, { a: 2 }, 0o644); });
        const tmps = seen.filter((x) => x[0].indexOf(dir) === 0);
        eq(tmps.length, 2);
        tmps.forEach((x) => {
            const base = path.basename(x[0]);
            ok(new RegExp('^status\\.json\\.' + process.pid + '\\.[0-9a-f]{8,}\\.tmp$').test(base), base);
            ok(x[1] === 'wx' || (typeof x[1] === 'number' && (x[1] & fs.constants.O_EXCL)), 'not exclusive: ' + x[1]);
        });
        ok(tmps[0][0] !== tmps[1][0]);
    });
    await test('writeJson sets the mode on the file it wrote, whatever the umask', () => {
        if (WIN) return skip('writeJson mode', 'no POSIX modes on Windows');
        const dir = tmpdir(), file = path.join(dir, 'x.json');
        const old = process.umask(0o077);
        try { writeJson(file, {}, 0o644); } finally { process.umask(old); }
        eq(fs.statSync(file).mode & 0o777, 0o644);
        writeJson(file, {}, 0o600);
        eq(fs.statSync(file).mode & 0o777, 0o600);
    });
    /* B5: something planted at the very tmp name writeJson is about to use (its random part made known here) */
    function withTmpName(hex, fn) {
        const real = nodeCrypto.randomBytes;
        nodeCrypto.randomBytes = (n) => Buffer.from(hex, 'hex').slice(0, n);
        try { return fn(); } finally { nodeCrypto.randomBytes = real; }
    }
    await test('a file planted at the tmp name about to be used is neither opened nor removed', () => {
        const dir = tmpdir(), file = path.join(dir, 'status.json');
        const tmp = file + '.' + process.pid + '.0123456789ab.tmp';
        fs.writeFileSync(tmp, 'planted');
        let err = null;
        withTmpName('0123456789ab', () => { try { writeJson(file, { a: 1 }, 0o644); } catch (e) { err = e; } });
        ok(err && err.code === 'EEXIST', String(err));
        eq(fs.readFileSync(tmp, 'utf8'), 'planted');
        ok(!fs.existsSync(file));
    });
    await test('a symlink planted at the tmp name about to be used is not followed', () => {
        if (WIN) return skip('planted symlink', 'symlinks need privilege on Windows; the service runs on Linux');
        const dir = tmpdir(), file = path.join(dir, 'status.json');
        const victim = path.join(dir, 'baseline.json');
        fs.writeFileSync(victim, 'keep');
        fs.chmodSync(victim, 0o600);
        const tmp = file + '.' + process.pid + '.0123456789ab.tmp';
        fs.symlinkSync(victim, tmp);
        let err = null;
        withTmpName('0123456789ab', () => { try { writeJson(file, { a: 1 }, 0o644); } catch (e) { err = e; } });
        ok(err && err.code === 'EEXIST', String(err));
        eq([fs.readFileSync(victim, 'utf8'), fs.statSync(victim).mode & 0o777], ['keep', 0o600]);
        ok(fs.lstatSync(tmp).isSymbolicLink());
        ok(!fs.existsSync(file));
    });
    await test('a failed write removes its tmp and throws', () => {
        const dir = tmpdir(), file = path.join(dir, 'status.json');
        fs.mkdirSync(file);
        fs.writeFileSync(path.join(file, 'inside'), 'x');
        let err = null;
        try { writeJson(file, { a: 1 }, 0o644); } catch (e) { err = e; }
        ok(err, 'no error');
        eq(fs.readdirSync(dir), ['status.json']);
    });
    done();
})();
