// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* fullview.js as the deploy tool and the unit run it, in a child process
 * with FULLVIEW_* pointing at temp folders: activate (the JSON result last,
 * "reboot" only when the local conf changed, the font copied, exit 0),
 * deactivate (only the tool's lines out, exit 0), boot (the conf and the
 * font, one journal line each, exit 0; the font late: copied on a later
 * try; never there: given up at the window's end, exit 0), a bad command
 * (exit 2).  node native/fullview/test/test_entry.js */
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { test, done, eq, ok, tmpdir, mode } = require('./t.js');
const lc = require('../local_conf.js');

const MAIN = path.join(__dirname, '..', 'fullview.js');
function unit(tag) {
    const d = tmpdir(tag);
    ['dataro1', 'dataro2', 'shm', 'cluster-render'].forEach((n) => fs.mkdirSync(path.join(d, n)));
    const u = {
        d,
        ro2: path.join(d, 'dataro2', 'BMWTARG.ttf'),
        copy: path.join(d, 'shm', 'fullview', 'BMWTARG.ttf'),
        conf: path.join(d, 'cluster-render', 'cluster-render.local.conf')
    };
    u.env = Object.assign({}, process.env, {
        FULLVIEW_FONTS: path.join(d, 'dataro1', 'BMWTARG.ttf') + ':' + u.ro2,
        FULLVIEW_DIR: path.join(d, 'shm', 'fullview'),
        FULLVIEW_LOCAL_CONF: u.conf,
        FULLVIEW_FONT_RETRY_MS: '50',
        FULLVIEW_FONT_WINDOW_MS: '400'
    });
    return u;
}
function run(u, cmd) {
    const r = cp.spawnSync(process.execPath, [MAIN, cmd], { env: u.env, encoding: 'utf8', timeout: 10000 });
    const lines = (r.stdout || '').trim().split('\n');
    let last = null;
    try { last = JSON.parse(lines[lines.length - 1]); } catch (e) { /* none */ }
    return { code: r.status, stdout: r.stdout, stderr: r.stderr, result: last };
}

(async () => {
    await test('activate: lines added, "reboot" set, the font copied, exit 0; again: no "reboot"', () => {
        const u = unit('act');
        fs.writeFileSync(u.ro2, 'font');
        fs.writeFileSync(u.conf, 'fade_ms = 300\n');
        let r = run(u, 'activate');
        eq(r.code, 0, r.stderr);
        ok(r.result && /panel_yield_slots = 0x202, panel_yield_ms = 1500/.test(r.result.status) && /next head-unit start/.test(r.result.reboot),
            r.stdout);
        ok(/copied to/.test(r.result.status), r.result.status);
        eq(r.stdout.trim().split('\n').length, 1, 'stdout holds the result alone');
        eq(fs.readFileSync(u.copy, 'utf8'), 'font');
        eq(fs.readFileSync(u.conf, 'latin1'), lc.LINES.panel_yield_slots + '\n' + lc.LINES.panel_yield_ms + '\nfade_ms = 300\n');
        r = run(u, 'activate');
        ok(r.code === 0 && r.result && r.result.reboot === undefined && /already/.test(r.result.status), r.stdout);
    });

    await test('activate without the font and without cluster-render\'s folder: exit 0, said in the status', () => {
        const u = unit('act2');
        fs.rmdirSync(path.dirname(u.conf));
        const r = run(u, 'activate');
        ok(r.code === 0 && r.result && r.result.reboot === undefined && /missing/.test(r.result.status) &&
            /not copied now/.test(r.result.status), r.stdout);
    });

    await test('deactivate: only the tool\'s lines out, exit 0; the font copy left', () => {
        const u = unit('deact');
        fs.writeFileSync(u.ro2, 'font');
        fs.writeFileSync(u.conf, 'fade_ms = 300\n');
        run(u, 'activate');
        const r = run(u, 'deactivate');
        ok(r.code === 0 && r.result && /took this tool's 2 line/.test(r.result.status) && r.result.reboot === undefined, r.stdout);
        eq(fs.readFileSync(u.conf, 'latin1'), 'fade_ms = 300\n');
        ok(fs.existsSync(u.copy));
        const again = run(u, 'deactivate');
        ok(again.code === 0 && /no line of this tool/.test(again.result.status), again.stdout);
    });

    await test('boot: the conf and the font, one line each, exit 0', () => {
        const u = unit('boot');
        fs.writeFileSync(u.ro2, 'font');
        const r = run(u, 'boot');
        eq(r.code, 0, r.stderr);
        const lines = r.stdout.trim().split('\n');
        eq(lines.length, 2, r.stdout);
        ok(/^fullview: cluster-render's local conf: made .*next head-unit start/.test(lines[0]), lines[0]);
        ok(/^fullview: BMW font: .*copied to /.test(lines[1]), lines[1]);
        eq(mode(u.copy), 0o644);
        eq(mode(u.conf), 0o644);
    });

    await test('boot: the font readable only later: copied on a later try', async () => {
        const u = unit('late');
        u.env.FULLVIEW_FONT_WINDOW_MS = '5000';
        const child = cp.spawn(process.execPath, [MAIN, 'boot'], { env: u.env });
        let out = '';
        child.stdout.on('data', (b) => { out += b; });
        setTimeout(() => fs.writeFileSync(u.ro2, 'font'), 200);
        const code = await new Promise((resolve) => child.on('exit', resolve));
        eq(code, 0);
        const lines = out.trim().split('\n');
        eq(lines.length, 3, out);
        ok(/not readable yet/.test(lines[1]) && /copied to/.test(lines[2]), out);
        eq(fs.readFileSync(u.copy, 'utf8'), 'font');
    });

    await test('boot: the font never readable: gives up at the window\'s end, exit 0', () => {
        const u = unit('never');
        const t0 = Date.now();
        const r = run(u, 'boot');
        ok(r.code === 0 && Date.now() - t0 >= 300, (Date.now() - t0) + ' ms');
        ok(/gave up after/.test(r.stdout) && r.stdout.trim().split('\n').length === 3, r.stdout);
    });

    await test('a bad command: exit 2, nothing written', () => {
        const u = unit('bad');
        const r = run(u, 'start');
        eq(r.code, 2);
        ok(!fs.existsSync(u.conf));
    });

    done();
})();
