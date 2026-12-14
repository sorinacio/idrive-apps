// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * The MGU App Kit, vendored at kit/ (kit/UPSTREAM.md): github.com/cauliflowermossgrape/idrive7-apps, MIT.
 *
 *   node tools/kit_vendor.js <idrive7-apps checkout>   kit/ anew from its kit/, and kit/UPSTREAM.json
 *   node tools/kit_vendor.js --check                   exits 1, naming them, when files under kit/ are not upstream's
 *
 * Only what the apps need is taken (SUBSET of its kit/, without LEAVE_OUT, and the repository's LICENSE). Text is written with LF; a file is compared with
 * CR LF read as LF (a Windows checkout). kit/UPSTREAM.md and kit/UPSTREAM.json are ours.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const KIT = path.join(__dirname, '..', 'kit');
const OWN = ['UPSTREAM.md', 'UPSTREAM.json'];
const SUBSET = ['platform', 'runtime', 'tools/build.py', 'tools/localize.py', 'tools/pack_data.py',
    'tools/locale-revisions.json', 'tools/make_icon.js', 'tools/oapgen'];
const LEAVE_OUT = ['runtime/locales'];      // other languages' catalogs: the apps are English
const ROOT_FILES = ['LICENSE'];             // the repository's (MIT), which covers its kit: kit/LICENSE here
const BINARY = /\.(png|jpg|wasm|wad|pack|bin|gz)$/i;

function lf(rel, buf) {
    return BINARY.test(rel) ? buf : Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function walk(dir, rel, out) {
    fs.readdirSync(rel ? path.join(dir, rel) : dir).sort().forEach((n) => {
        const r = rel ? rel + '/' + n : n;
        if (fs.statSync(path.join(dir, r)).isDirectory()) walk(dir, r, out);
        else out.push(r);
    });
    return out;
}
/** The subset's files under src (an upstream kit/), relative to it. */
function listed(src) {
    const out = [];
    SUBSET.forEach((s) => {
        if (fs.statSync(path.join(src, s)).isDirectory()) walk(src, s, out);
        else out.push(s);
    });
    return out.filter((r) => !LEAVE_OUT.some((l) => r === l || r.startsWith(l + '/'))).sort();
}
function vendor(upstream, kitDir, opts) {
    const o = opts || {};
    const src = path.join(upstream, 'kit');
    const commit = o.commit || cp.execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const files = listed(src);
    if (fs.existsSync(kitDir)) {
        fs.readdirSync(kitDir).filter((n) => OWN.indexOf(n) < 0)
            .forEach((n) => fs.rmSync(path.join(kitDir, n), { recursive: true, force: true }));
    }
    const hashes = {};
    ROOT_FILES.map((r) => [r, path.join(upstream, r)]).concat(files.map((r) => [r, path.join(src, r)])).forEach(([r, from]) => {
        const data = lf(r, fs.readFileSync(from));
        fs.mkdirSync(path.dirname(path.join(kitDir, r)), { recursive: true });
        fs.writeFileSync(path.join(kitDir, r), data);
        hashes[r] = sha(data);
    });
    fs.writeFileSync(path.join(kitDir, 'UPSTREAM.json'), JSON.stringify({
        repository: 'https://github.com/cauliflowermossgrape/idrive7-apps', commit, rootFiles: ROOT_FILES, subset: SUBSET, leftOut: LEAVE_OUT,
        files: hashes,
    }, null, 2) + '\n');
    return { commit, files: files.length + ROOT_FILES.length };
}
function check(kitDir) {
    const up = JSON.parse(fs.readFileSync(path.join(kitDir, 'UPSTREAM.json'), 'utf8'));
    const have = walk(kitDir, '', []).filter((r) => OWN.indexOf(r) < 0);
    const out = [];
    have.forEach((r) => {
        if (!up.files[r]) out.push('not upstream: kit/' + r);
        else if (sha(lf(r, fs.readFileSync(path.join(kitDir, r)))) !== up.files[r]) out.push('changed: kit/' + r);
    });
    Object.keys(up.files).forEach((r) => { if (have.indexOf(r) < 0) out.push('missing: kit/' + r); });
    return out.sort();
}
module.exports = { vendor, check, listed };

if (require.main === module) {
    const arg = process.argv[2];
    if (arg === '--check') {
        const p = check(KIT);
        p.forEach((x) => console.log(x));
        console.log(p.length ? `${p.length} file(s) differ from upstream` : 'kit/ is upstream\'s');
        process.exitCode = p.length ? 1 : 0;
    } else if (arg) {
        console.log(JSON.stringify(vendor(path.resolve(arg), KIT), null, 2));
    } else {
        console.error('usage: node tools/kit_vendor.js <idrive7-apps checkout> | --check');
        process.exitCode = 2;
    }
}
