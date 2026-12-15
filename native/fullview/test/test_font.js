// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* font.js on temp folders: the first readable source taken (dataro1
 * missing, a folder, empty or unreadable: dataro2), none readable, the copy
 * 0644 in a folder of ours 0755 with no new file left, an unchanged copy
 * not written again, a changed one replaced, a planted link or file or
 * another user's folder in DIR's place, a dead writer's leftover removed;
 * and the retries: one line per outcome, a font that turns up later taken,
 * giving up at the window's end.  node native/fullview/test/test_font.js */
const fs = require('fs');
const path = require('path');
const { test, done, eq, ok, tmpdir, mode, ROOT } = require('./t.js');
const font = require('../font.js');

function setup() {
    const d = tmpdir('font');
    const ro1 = path.join(d, 'dataro1', 'BMWTARG.ttf'), ro2 = path.join(d, 'dataro2', 'BMWTARG.ttf');
    fs.mkdirSync(path.join(d, 'dataro1'));
    fs.mkdirSync(path.join(d, 'dataro2'));
    return { d, ro1, ro2, sources: [ro1, ro2], dir: path.join(d, 'shm', 'fullview'), shm: path.join(d, 'shm') };
}
const FONT = Buffer.from('\0\x01\0\0 a font: copied as it is, whatever it holds \xff\xfe', 'latin1');
function onlyTheFont(dir) { return fs.readdirSync(dir).join(',') === 'BMWTARG.ttf'; }

(async () => {
    await test('dataro1 missing, dataro2 has it: copied from dataro2, 0644 in a 0755 folder, no new file left', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.writeFileSync(s.ro2, FONT);
        const r = font.copy(s);
        ok(r.ok && r.copied && r.from === s.ro2 && r.size === FONT.length, JSON.stringify(r));
        const to = path.join(s.dir, 'BMWTARG.ttf');
        ok(fs.readFileSync(to).equals(FONT));
        eq(mode(to), 0o644);
        eq(mode(s.dir), 0o755);
        ok(onlyTheFont(s.dir), fs.readdirSync(s.dir).join(','));
    });

    await test('dataro1 is taken first when both have it', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.writeFileSync(s.ro1, 'one');
        fs.writeFileSync(s.ro2, 'two');
        const r = font.copy(s);
        ok(r.ok && r.from === s.ro1 && fs.readFileSync(path.join(s.dir, 'BMWTARG.ttf'), 'utf8') === 'one');
    });

    await test('a folder or an empty file in dataro1\'s place: skipped for dataro2', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.mkdirSync(s.ro1);
        fs.writeFileSync(s.ro2, FONT);
        ok(font.copy(s).from === s.ro2);
        const t = setup();
        fs.mkdirSync(t.shm);
        fs.writeFileSync(t.ro1, '');
        fs.writeFileSync(t.ro2, FONT);
        ok(font.copy(t).from === t.ro2);
    });

    await test('dataro1 unreadable (EACCES): dataro2 taken' + (ROOT ? ' (skipped as root: root reads it)' : ''), () => {
        if (ROOT) return;
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.writeFileSync(s.ro1, 'unreadable');
        fs.chmodSync(s.ro1, 0);
        fs.writeFileSync(s.ro2, FONT);
        const r = font.copy(s);
        ok(r.ok && r.from === s.ro2, JSON.stringify(r));
        fs.chmodSync(path.dirname(s.ro1), 0);   // the folder too: dataro is drwxrwx--- sps_8000:mgu_data
        const r2 = font.readFirst(s.sources);
        ok(r2.from === s.ro2, JSON.stringify(r2));
        fs.chmodSync(path.dirname(s.ro1), 0o755);
    });

    await test('none readable: not copied, each source with its reason, nothing made', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.writeFileSync(s.ro2, '');
        const r = font.copy(s);
        ok(!r.ok && r.why.indexOf(s.ro1 + ': ENOENT') >= 0 && r.why.indexOf(s.ro2 + ': empty') >= 0, r.why);
        ok(!fs.existsSync(s.dir));
    });

    await test('an unchanged copy is not written again (same inode); a wrong mode set back to 0644', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.writeFileSync(s.ro2, FONT);
        font.copy(s);
        const to = path.join(s.dir, 'BMWTARG.ttf');
        const ino = fs.statSync(to).ino;
        fs.chmodSync(to, 0o600);
        const r = font.copy(s);
        ok(r.ok && !r.copied, JSON.stringify(r));
        eq(fs.statSync(to).ino, ino);
        eq(mode(to), 0o644);
    });

    await test('a copy of another size, or of the same size with other bytes: replaced', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.writeFileSync(s.ro2, FONT);
        font.copy(s);
        const to = path.join(s.dir, 'BMWTARG.ttf');
        fs.writeFileSync(to, 'short');
        ok(font.copy(s).copied && fs.readFileSync(to).equals(FONT));
        const same = Buffer.from(FONT);
        same[3] ^= 1;
        fs.writeFileSync(to, same);
        ok(font.copy(s).copied && fs.readFileSync(to).equals(FONT));
        eq(mode(to), 0o644);
        ok(onlyTheFont(s.dir));
    });

    await test('a symlink planted in DIR\'s place: removed, its target left alone, a real folder made', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        const elsewhere = path.join(s.d, 'elsewhere');
        fs.mkdirSync(elsewhere);
        fs.symlinkSync(elsewhere, s.dir);
        fs.writeFileSync(s.ro2, FONT);
        ok(font.copy(s).ok);
        ok(!fs.lstatSync(s.dir).isSymbolicLink() && fs.lstatSync(s.dir).isDirectory());
        eq(fs.readdirSync(elsewhere), []);
    });

    await test('a file in DIR\'s place: replaced by the folder; a folder 0777 set to 0755', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.writeFileSync(s.dir, 'x');
        fs.writeFileSync(s.ro2, FONT);
        ok(font.copy(s).ok && fs.lstatSync(s.dir).isDirectory());
        fs.chmodSync(s.dir, 0o777);
        ok(font.copy(s).ok);
        eq(mode(s.dir), 0o755);
    });

    await test('another user\'s folder in DIR\'s place: moved aside, ours made' + (ROOT ? '' : ' (skipped: needs root to chown)'), () => {
        if (!ROOT) return;
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.mkdirSync(s.dir);
        fs.chownSync(s.dir, 1234, 1234);
        fs.writeFileSync(s.ro2, FONT);
        ok(font.copy(s).ok);
        eq(fs.statSync(s.dir).uid, 0);
        ok(fs.readdirSync(s.shm).some((n) => n.indexOf('fullview.bad.') === 0));
    });

    await test('a new file a dead writer left is removed; the copy goes on', () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        fs.mkdirSync(s.dir, 0o755);
        const stale = path.join(s.dir, '.BMWTARG.ttf.fullview-4194303-0badf00d.tmp');
        fs.writeFileSync(stale, 'half');
        fs.writeFileSync(s.ro2, FONT);
        ok(font.copy(s).ok && !fs.existsSync(stale) && onlyTheFont(s.dir));
    });

    await test('retries: missing at first, there on the third try: copied; one line per outcome', async () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        const lines = [];
        setTimeout(() => fs.writeFileSync(s.ro2, FONT), 120);
        const r = await new Promise((resolve) => font.copyWithRetries(Object.assign({ retryMs: 50, windowMs: 5000 }, s),
            (l) => lines.push(l), resolve));
        ok(r.ok && r.copied, JSON.stringify(r));
        eq(lines.length, 2, lines.join('\n'));
        ok(/^BMW font not readable yet \(.*ENOENT.*\); trying again every/.test(lines[0]), lines[0]);
        ok(/^BMW font: .*dataro2.* copied to /.test(lines[1]), lines[1]);
    });

    await test('retries: never readable: gives up at the window\'s end, the reason said once more', async () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        const lines = [];
        const t0 = Date.now();
        const r = await new Promise((resolve) => font.copyWithRetries(Object.assign({ retryMs: 40, windowMs: 300 }, s),
            (l) => lines.push(l), resolve));
        const took = Date.now() - t0;
        ok(!r.ok && took >= 200 && took < 2000, took + ' ms');
        eq(lines.length, 2, lines.join('\n'));
        ok(/^BMW font not copied: .*; gave up after \d+ s/.test(lines[1]), lines[1]);
    });

    await test('retries: a reason that changes is said again', async () => {
        const s = setup();
        fs.mkdirSync(s.shm);
        const lines = [];
        setTimeout(() => fs.writeFileSync(s.ro2, ''), 70);
        const r = await new Promise((resolve) => font.copyWithRetries(Object.assign({ retryMs: 30, windowMs: 250 }, s),
            (l) => lines.push(l), resolve));
        ok(!r.ok);
        eq(lines.length, 3, lines.join('\n'));
        ok(/empty/.test(lines[1]) && /empty/.test(lines[2]), lines.join('\n'));
    });

    done();
})();
