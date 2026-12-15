// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* What this tool writes, read by cluster-render's own settings code: the
 * renderer's settings.cpp, config.cpp, holds.cpp and log.cpp (from
 * native/cluster-render/src, unchanged) built with conf_check.cpp, which
 * loads the shipped cluster-render.conf with its local_conf pointed at the
 * file (as `cluster-render -c` at the service's start) and iDrive 7's
 * targets. Each file the tool makes or adds to loads (no exit 2) with the
 * panel giving way to 0x202 for 1500 ms; an owner's value is the one taken;
 * after the removal the built-in values are back; and local_conf.js's
 * mirror of the parser gives the values and the refusals the real one
 * does. Skipped without a C++ compiler ($CXX, else c++).
 *   node native/fullview/test/test_parser.js */
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { test, done, eq, ok, tmpdir } = require('./t.js');
const lc = require('../local_conf.js');

const CR = path.join(__dirname, '..', '..', 'cluster-render');
const SHIPPED = path.join(CR, 'cluster-render.conf');
const CXX = process.env.CXX || 'c++';

function build(out) {
    const v = cp.spawnSync(CXX, ['--version'], { encoding: 'utf8' });
    if (v.error || v.status !== 0) return null;
    const exe = path.join(out, 'conf_check');
    const args = ['-std=c++14', '-O0', '-w', '-I', path.join(CR, 'src'), '-I', path.join(CR, 'include'), '-I', path.join(CR, 'kit'),
        '-I', CR, '-isystem', path.join(CR, 'dcsm', 'third_party', 'vsomeip', 'interface'), '-I', path.join(CR, 'abi', 'include'),
        '-o', exe, path.join(__dirname, 'conf_check.cpp')]
        .concat(['settings.cpp', 'config.cpp', 'holds.cpp', 'log.cpp'].map((f) => path.join(CR, 'src', f)), ['-lpthread']);
    const r = cp.spawnSync(CXX, args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('building conf_check failed:\n' + r.stderr);
    return exe;
}

(async () => {
    const d = tmpdir('parser');
    let exe;
    try { exe = build(d); } catch (e) {
        await test('conf_check builds from cluster-render\'s sources', () => { throw e; });
        done();
        return;
    }
    if (!exe) {
        console.log('skipped: no C++ compiler (' + CXX + '); the mirror\'s checks are in test_conf.js');
        done();
        return;
    }
    fs.mkdirSync(path.join(d, 'cluster-render'));
    const file = path.join(d, 'cluster-render', 'cluster-render.local.conf');
    const scratch = path.join(d, 'main.conf');
    /* cluster-render reading file: { code, raw: {key: value}, panel: 'slots ms' } */
    const read = () => {
        const r = cp.spawnSync(exe, [SHIPPED, file, scratch], { encoding: 'utf8' });
        const raw = {};
        let panel = null, error = null;
        (r.stdout || '').split('\n').forEach((l) => {
            let m = /^(panel_yield_slots|panel_yield_ms)=(.*)$/.exec(l);
            if (m) raw[m[1]] = m[2];
            m = /^panel yield_slots=(\S*) yield_ms=(-?\d+)$/.exec(l);
            if (m) panel = m[1] + ' ' + m[2];
            if (/^error: /.test(l)) error = l;
        });
        return { code: r.status, raw, panel, error, out: r.stdout + r.stderr };
    };
    const mirror = (k) => lc.effective(fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : '', k, lc.DEFAULTS[k]);
    const agrees = (r) => {
        eq(r.raw.panel_yield_slots, mirror('panel_yield_slots'), 'the mirror reads panel_yield_slots as cluster-render does');
        eq(r.raw.panel_yield_ms, mirror('panel_yield_ms'), 'the mirror reads panel_yield_ms as cluster-render does');
    };
    const reset = () => { try { fs.unlinkSync(file); } catch (e) { /* none */ } };

    await test('no local conf: the built-in values (the panel gives way to nothing)', () => {
        reset();
        const r = read();
        ok(r.code === 0 && r.panel === ' 1500', r.out);
        agrees(r);
    });

    await test('the file the tool makes: loads, the panel gives way to 0x202 for 1500 ms', () => {
        reset();
        lc.ensure(file);
        const r = read();
        ok(r.code === 0 && r.raw.panel_yield_slots === '0x202' && r.raw.panel_yield_ms === '1500' && r.panel === '0x202 1500', r.out);
        agrees(r);
    });

    const OWNER = Buffer.concat([
        Buffer.from('# my settings\n\nupload_kb_per_s = 4000   # a ceiling\n\thud_yield_slots\t=\t0x322 \r\n', 'latin1'),
        Buffer.from('map_yield_slots += 0x112\n# caf\xe9 é中\n', 'utf8'),
        Buffer.from('fade_ms = 300', 'latin1')
    ]);
    await test('an owner\'s file with tabs, CRLF, comments, += and no last line end: loads with the lines added', () => {
        reset();
        fs.writeFileSync(file, OWNER);
        ok(read().code === 0, 'the owner\'s file loads before');
        lc.ensure(file);
        const r = read();
        ok(r.code === 0 && r.panel === '0x202 1500', r.out);
        agrees(r);
        lc.remove(file);
        ok(fs.readFileSync(file).equals(OWNER));
        const back = read();
        ok(back.code === 0 && back.panel === ' 1500', back.out);
    });

    await test('a CRLF file: loads with the lines added in CRLF', () => {
        reset();
        fs.writeFileSync(file, 'fade_ms = 300\r\nupload_kb_per_s = 4000\r\n');
        lc.ensure(file);
        const r = read();
        ok(r.code === 0 && r.panel === '0x202 1500', r.out);
        agrees(r);
    });

    await test('the owner\'s panel_yield_ms = 2000 and panel_yield_slots += 0x201: theirs taken', () => {
        reset();
        fs.writeFileSync(file, 'panel_yield_ms = 2000\n');
        lc.ensure(file);
        let r = read();
        ok(r.code === 0 && r.panel === '0x202 2000', r.out);
        agrees(r);
        fs.writeFileSync(file, 'panel_yield_slots += 0x201\n');
        lc.ensure(file);
        r = read();
        ok(r.code === 0 && r.panel === '0x201 1500', r.out);
        agrees(r);
    });

    await test('the mirror agrees on values set again, lists added to, comments and blanks', () => {
        const cases = [
            'panel_yield_slots = 0x1\npanel_yield_slots = 0x2\n',
            'panel_yield_slots += 0x1, 0x2,\npanel_yield_slots += 0x2,0x3\n',
            '  panel_yield_slots   =   0x202,0x203   # c = d\n\t\r\n#panel_yield_ms = 1\n',
            'panel_yield_ms=  \npanel_yield_slots = 0x202 #\n',
            'panel_yield_slots = 0x202\npanel_yield_slots +=\n'
        ];
        cases.forEach((c) => {
            fs.writeFileSync(file, c);
            const r = read();
            eq(r.code, 0, r.out);
            agrees(r);
        });
    });

    await test('a line cluster-render refuses (exit 2) is one the mirror refuses, and the tool leaves that file alone', () => {
        ['oops\n', 'panel_yield_slots\n', 'x #= 1\n'].forEach((c) => {
            fs.writeFileSync(file, 'fade_ms = 300\n' + c);
            const r = read();
            ok(r.code === 2 && /expected key=value/.test(r.error), r.out);
            ok(lc.parse(fs.readFileSync(file, 'latin1')).error, 'the mirror refuses ' + JSON.stringify(c));
            ok(!lc.ensure(file).changed);
            eq(fs.readFileSync(file, 'latin1'), 'fade_ms = 300\n' + c);
        });
    });

    done();
})();
