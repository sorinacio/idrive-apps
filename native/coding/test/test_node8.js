// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The service runs on the MGU's node 8.16, and so do its tests (plan 4, Task 1) and the app: no syntax or API newer
 * than that in the service's files, in test/*.js or in apps/robertn_coding/src/*.js. */
const fs = require('fs');
const path = require('path');
const { test, done, ok } = require('./t.js');
/* Each pattern with a line it must catch, so that a pattern that matches nothing fails here. */
const FORBIDDEN = [
    [/\?\./, 'a?.b'],
    [/\?\?/, 'a ?? b'],
    [/\.flat\(/, 'x.flat()'],
    [/\.flatMap\(/, 'x.flatMap(f)'],
    [/Array\.prototype\.flat/, 'Array.prototype.flat.call(x)'],
    [/Object\.fromEntries/, 'Object.fromEntries(x)'],
    [/catch\s*\{/, 'try { a(); } catch { b(); }'],
    [/recursive\s*:/, '{ recursive: true }'],
    [/mkdirSync\([^)]*recursive/, 'fs.mkdirSync(d, opts.recursive)'],
    [/\{\s*\.\.\.\w/, 'const o = { ...a }'],
    [/\bBigInt\(\s*['"0-9]/, 'BigInt(1)'],
    [/\.finally\(/, 'p.finally(() => x)'],
    [/\(\?<[A-Za-z_$]/, '/(?<year>\\d+)/'],
    [/\(\?<[=!]/, '/(?<=a)b/'],
    [/\.promises\b/, 'require("fs").promises.readFile(f)'],
    [/\bfs\.promises\b/, 'fs.promises.readFile(f)'],
    [/\bURL\(/, 'new URL(u)'],
    [/\bText(En|De)coder\b/, 'new TextDecoder()'],
    [/\bglobalThis\b/, 'globalThis.x = 1'],
    [/\.matchAll\(/, 's.matchAll(re)'],
    [/\.trim(Start|End)\(/, 's.trimStart()'],
    [/\brmSync\(/, 'fs.rmSync(d)'],
    [/\bfs\.rm\(/, 'fs.rm(d, cb)'],
    /* node 10 and later, as tests would meet them: generated keys and KeyObjects, newer assert, fs and Promise helpers */
    [/\bgenerateKeyPair(Sync)?\b/, "crypto.generateKeyPairSync('rsa', o)"],
    [/\bformat\s*:\s*['"]jwk['"]/, "k.export({ format: 'jwk' })"],
    [/\bcreate(Private|Public|Secret)Key\b/, 'crypto.createPrivateKey(pem)'],
    [/\bKeyObject\b/, 'crypto.KeyObject.from(k)'],
    [/\bassert\.(rejects|doesNotReject|match|doesNotMatch)\b/, 'assert.rejects(p)'],
    [/\bwithFileTypes\b/, 'fs.readdirSync(d, { withFileTypes: true })'],
    [/\b(opendir|opendirSync|lutimes|lutimesSync)\b/, 'fs.opendirSync(d)'],
    [/\brealpathSync\.native\b/, 'fs.realpathSync.native(p)'],
    [/\bPromise\.(allSettled|any)\b/, 'Promise.allSettled(ps)'],
    [/\bqueueMicrotask\b/, 'queueMicrotask(f)'],
    [/\bstructuredClone\b/, 'structuredClone(o)'],
    [/\bAbortController\b/, 'new AbortController()'],
    [/\.replaceAll\(/, 's.replaceAll(a, b)'],
    [/\.at\(-?\d/, 'a.at(-1)'],
    [/\bObject\.hasOwn\b/, 'Object.hasOwn(o, k)'],
    [/\.findLast(Index)?\(/, 'a.findLast(f)'],
    [/\brandom(UUID|Int)\(/, 'crypto.randomUUID()'],
    [/\bhrtime\.bigint\b/, 'process.hrtime.bigint()'],
    [/\b(read|write)Big(U?Int64)/, 'b.readBigUInt64BE(0)'],
    [/\butil\.types\b/, 'util.types.isDate(d)'],
    [/\bfor\s+await\b/, 'for await (const x of s) f(x)'],
    [/(\|\||&&)=/, 'a ||= b'],
    [/\bfs\/promises\b|\btimers\/promises\b/, "require('fs/promises')"]
];
/* More forms the review named, each caught by some pattern above. */
const SAMPLES = ['x.trimEnd()', 'URL("http://x")', 'new TextEncoder()', '/(?<!a)b/', 'fs.mkdirSync(d, { recursive: true })',
    'nodeCrypto.generateKeyPairSync', 'privateKey.export({format: "jwk"})', 'a &&= b', 'fs.mkdirSync(p.state, { recursive: true })'];
function strip(src) { return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''); }
/* This file holds the patterns and their samples: they are left out of its own scan; the rest of it is scanned. */
function withoutSamples(src) {
    const a = src.indexOf('const FORBIDDEN = ['), b = src.indexOf('function strip(');
    return a >= 0 && b > a ? src.slice(0, a) + src.slice(b) : src;
}
const SERVICE = path.join(__dirname, '..');
const APP_SRC = path.join(__dirname, '..', '..', '..', 'apps', 'robertn_coding', 'src');
/* What the scan covers, each file with its label: the service, its tests and the app's src (it runs on the MGU too). */
function targets() {
    const js = (dir, label) => fs.readdirSync(dir).filter((x) => /\.js$/.test(x)).sort().map((f) => ({ dir, f, label: label + f }));
    return js(SERVICE, '').concat(js(__dirname, 'test/'), js(APP_SRC, 'apps/robertn_coding/src/'));
}
function scan(dir, f, allowBigInt) {
    let src = fs.readFileSync(path.join(dir, f), 'utf8');
    if (dir === __dirname && f === path.basename(__filename)) src = withoutSamples(src);
    src = strip(src);
    FORBIDDEN.forEach((x) => ok(!x[0].test(src) || (allowBigInt && /BigInt/.test(x[0].source)), f + ' uses ' + x[0]));
}
(async () => {
    await test('every pattern catches what it is for', () => {
        FORBIDDEN.forEach((x) => ok(x[0].test(x[1]), x[0] + ' misses ' + x[1]));
        SAMPLES.forEach((s) => ok(FORBIDDEN.some((x) => x[0].test(s)), 'nothing catches ' + s));
    });
    await test('only the patterns and their samples are left out of this file\'s own scan', () => {
        const own = withoutSamples(fs.readFileSync(__filename, 'utf8'));
        FORBIDDEN.forEach((x) => ok(own.indexOf(x[1]) < 0, 'the sample ' + x[1] + ' is scanned'));
        SAMPLES.forEach((s) => ok(own.indexOf(s) < 0, 'the sample ' + s + ' is scanned'));
        ok(own.indexOf('function withoutSamples(') >= 0 && own.indexOf('function scan(') >= 0, 'the rest is not scanned');
    });
    await test('the scan covers the service, test/*.js and the app\'s src/*.js', () => {
        const labels = targets().map((x) => x.label);
        ['jobs.js', 'test/test_node8.js', 'apps/robertn_coding/src/robertn_coding.js', 'apps/robertn_coding/src/screens.js']
            .forEach((l) => ok(labels.indexOf(l) >= 0, l + ' is not scanned'));
    });
    for (const x of targets()) {
        await test('node 8: ' + x.label, () => scan(x.dir, x.f, x.label === 'crypto.js'));
    }
    done();
})();
