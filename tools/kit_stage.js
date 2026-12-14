// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * Stages a kit app into its package tree: apps/<id>/ui/ (app.json without a version, its modules, icon.png) and
 * the shared page layer ui-shared/*.js, built by the vendored kit's kit/tools/build.py, into apps/<id>/package/.
 *
 *   node tools/kit_stage.js apps/<id>            package/ anew
 *   node tools/kit_stage.js apps/<id> --check    exits 1, naming the files, when package/ is not what it would write
 *
 * The build runs in a temp root (kit/, apps/<id>/, a stand-in oap-sdk/), so nothing is written beside the sources.
 * The version is package/package.json's: the release writes it there. CHANGELOG.md and LICENSE are package/'s
 * own. The head unit makes node_modules/oap-sdk at install (tools/oap_link.js, "module" mode), so the tree has none.
 * Text is written with LF, and compared with CR LF read as LF (a Windows checkout). The JSON files the release
 * stamps are written as it writes them (release.js writeVersion). Needs Python 3: PYTHON, else python3 (python on
 * Windows).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const REPO = path.join(__dirname, '..');
const FILES = ['config', 'rhmiData', 'package.json', 'npm-shrinkwrap.json', 'permissions.json', 'javascript', 'manifest.json',
    'CHANGELOG.md', 'LICENSE'];
const STAMPED = ['npm-shrinkwrap.json', 'rhmiData/application.json', 'javascript/kit/app-spec.json'];
const BINARY = /\.(png|jpg|wasm|wad|pack|bin|gz)$/i;

function lf(rel, buf) {
    return BINARY.test(rel) ? buf : Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}
function walk(dir, rel, out) {
    fs.readdirSync(rel ? path.join(dir, rel) : dir).sort().forEach((n) => {
        const r = rel ? rel + '/' + n : n;
        if (fs.statSync(path.join(dir, r)).isDirectory()) walk(dir, r, out);
        else out.push(r);
    });
    return out;
}
function copyTree(from, to) {
    walk(from, '', []).forEach((r) => {
        fs.mkdirSync(path.dirname(path.join(to, r)), { recursive: true });
        fs.writeFileSync(path.join(to, r), lf(r, fs.readFileSync(path.join(from, r))));
    });
}
const json = (o) => Buffer.from(JSON.stringify(o, null, 2) + '\n', 'utf8');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const modules = (dir) => fs.readdirSync(dir).filter((n) => /\.js$/.test(n)).sort();

/** What package/ should hold: Map rel -> Buffer. */
function make(appDir, opts) {
    const repo = (opts && opts.repo) || REPO;
    const id = path.basename(path.resolve(appDir));
    const ui = path.join(appDir, 'ui'), pkgDir = path.join(appDir, 'package'), shared = path.join(repo, 'ui-shared');
    const spec = readJson(path.join(ui, 'app.json'));
    if (spec.id !== id) throw new Error(`${ui}/app.json: id ${spec.id}, not ${id}`);
    spec.version = readJson(path.join(pkgDir, 'package.json')).version;
    const keep = {};
    ['CHANGELOG.md', 'LICENSE'].forEach((n) => { keep[n] = lf(n, fs.readFileSync(path.join(pkgDir, n))); });
    modules(shared).forEach((n) => {
        if (fs.existsSync(path.join(ui, n))) throw new Error(`${ui}/${n}: the name of a shared module (ui-shared/${n})`);
    });

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-stage-'));
    try {
        copyTree(path.join(repo, 'kit'), path.join(root, 'kit'));
        const app = path.join(root, 'apps', id);
        fs.mkdirSync(app, { recursive: true });
        fs.writeFileSync(path.join(app, 'app.json'), json(spec));
        modules(ui).forEach((n) => fs.writeFileSync(path.join(app, n), lf(n, fs.readFileSync(path.join(ui, n)))));
        modules(shared).forEach((n) => fs.writeFileSync(path.join(app, n), lf(n, fs.readFileSync(path.join(shared, n)))));
        if (fs.existsSync(path.join(ui, 'icon.png'))) fs.copyFileSync(path.join(ui, 'icon.png'), path.join(app, 'icon.png'));
        fs.mkdirSync(path.join(root, 'oap-sdk'));
        fs.writeFileSync(path.join(root, 'oap-sdk', 'index.js'), 'module.exports = {};\n');
        fs.writeFileSync(path.join(root, 'oap-sdk', 'package.json'), '{ "name": "oap-sdk", "version": "0.0.0" }\n');
        const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
        const r = cp.spawnSync(python, [path.join('kit', 'tools', 'build.py'), id], { cwd: root, encoding: 'utf8',
            env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' }) });
        if (r.status !== 0) {
            throw new Error(`the kit build of ${id} failed (${r.error ? r.error.message : 'exit ' + r.status}):\n` +
                ((r.stdout || '') + (r.stderr || '')).slice(-4000));
        }
        const src = path.join(root, 'dist', id, 'source');
        const out = new Map();
        walk(src, '', []).filter((rel) => !/^node_modules\//.test(rel))
            .forEach((rel) => out.set(rel, lf(rel, fs.readFileSync(path.join(src, rel)))));
        const pkg = JSON.parse(out.get('package.json').toString('utf8'));
        out.set('package.json', json(Object.assign(pkg, { description: spec.description, author: 'sorinacio',
            license: 'GPL-3.0-or-later', files: FILES, mguLocalOnly: true })));
        STAMPED.forEach((rel) => { if (out.has(rel)) out.set(rel, json(JSON.parse(out.get(rel).toString('utf8')))); });
        Object.keys(keep).forEach((n) => out.set(n, keep[n]));
        return out;
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}
function differences(appDir, want) {
    const pkgDir = path.join(appDir, 'package');
    const have = fs.existsSync(pkgDir) ? walk(pkgDir, '', []) : [];
    const out = [];
    have.forEach((rel) => {
        if (!want.has(rel)) out.push('not made: ' + rel);
        else if (!lf(rel, fs.readFileSync(path.join(pkgDir, rel))).equals(want.get(rel))) out.push('changed: ' + rel);
    });
    want.forEach((v, rel) => { if (have.indexOf(rel) < 0) out.push('missing: ' + rel); });
    return out.sort();
}
function stage(appDir, opts) {
    const want = make(appDir, opts);
    const pkgDir = path.join(appDir, 'package');
    fs.rmSync(pkgDir, { recursive: true, force: true });
    want.forEach((data, rel) => {
        fs.mkdirSync(path.dirname(path.join(pkgDir, rel)), { recursive: true });
        fs.writeFileSync(path.join(pkgDir, rel), data);
    });
    return want.size;
}
function check(appDir, opts) { return differences(appDir, make(appDir, opts)); }

module.exports = { stage, check, make, FILES };

if (require.main === module) {
    const dir = process.argv[2], checking = process.argv[3] === '--check';
    if (!dir) {
        console.error('usage: node tools/kit_stage.js apps/<id> [--check]');
        process.exitCode = 2;
    } else if (checking) {
        const p = check(path.resolve(dir));
        p.forEach((x) => console.log(x));
        console.log(p.length ? `${dir}/package is not what ${dir}/ui and kit/ make: node tools/kit_stage.js ${dir}` : `${dir}/package is up to date`);
        process.exitCode = p.length ? 1 : 0;
    } else {
        console.log(`${dir}/package: ${stage(path.resolve(dir))} files`);
    }
}
