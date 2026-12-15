// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* local_conf.js on temp files: a missing file made (0644, the two lines);
 * an owner's file kept byte for byte after the lines added at its top
 * (comments, tabs, CRLF, '#' after a value, +=, bytes that are not ASCII,
 * no line end at the end), CRLF taken over; a key the owner sets (= or +=,
 * anywhere) never added or changed; a second run changing nothing; the
 * mode kept; a symlink, a refused line, a missing folder left alone; and
 * the removal taking out exactly the tool's lines, the file back byte for
 * byte, a file holding only them removed, an owner's look-alike kept. The
 * parser mirror against what config.cpp does.
 *   node native/fullview/test/test_conf.js */
const fs = require('fs');
const path = require('path');
const { test, done, eq, ok, tmpdir, mode } = require('./t.js');
const lc = require('../local_conf.js');

const A = lc.LINES.panel_yield_slots, B = lc.LINES.panel_yield_ms;
function setup() {
    const d = tmpdir('conf');
    fs.mkdirSync(path.join(d, 'cluster-render'));
    return path.join(d, 'cluster-render', 'cluster-render.local.conf');
}
const bin = (f) => fs.readFileSync(f);
const OWNER = Buffer.concat([
    Buffer.from('# my settings\n\nupload_kb_per_s = 4000   # a ceiling\n\thud_yield_slots\t=\t0x322 \r\n', 'latin1'),
    Buffer.from('map_yield_slots += 0x112\n# caf\xe9 é中\n', 'utf8'),
    Buffer.from('fade_ms = 300', 'latin1')   // no line end at the end
]);
const val = (text, k) => lc.effective(text, k, lc.DEFAULTS[k]);

(async () => {
    await test('parser mirror: comments anywhere, trim of space/tab/CR, = and +=, a line without = refused', () => {
        eq(lc.parseLine('  # x = 1'), null);
        eq(lc.parseLine('\t \r'), null);
        eq(lc.parseLine(' a = b # c = d\r'), { key: 'a', value: 'b', append: false });
        eq(lc.parseLine('a+=x,y'), { key: 'a', value: 'x,y', append: true });
        eq(lc.parseLine('a + = x'), { key: 'a', value: 'x', append: true });
        eq(lc.parseLine('a=b=c'), { key: 'a', value: 'b=c', append: false });
        ok(lc.parseLine('just words').error);
        ok(lc.parseLine('x #= 1').error, 'the = after # is a comment');
        eq(val('panel_yield_slots = 0x1\npanel_yield_slots = 0x2\n', 'panel_yield_slots'), '0x2');
        eq(val('panel_yield_slots += 0x1, 0x2,\npanel_yield_slots += 0x2,0x3\n', 'panel_yield_slots'), '0x1,0x2,0x3');
        eq(lc.parse('a = 1\nb\n').n, 2);
        eq(val('', 'panel_yield_ms'), '1500');
        eq(lc.parseLine(A), { key: 'panel_yield_slots', value: '0x202', append: false });
        eq(lc.parseLine(B), { key: 'panel_yield_ms', value: '1500', append: false });
    });

    await test('missing file: made, 0644, the two lines and nothing else, read as 0x202 and 1500', () => {
        const f = setup();
        const r = lc.ensure(f);
        ok(r.changed && r.created && r.added.join() === 'panel_yield_slots,panel_yield_ms', JSON.stringify(r));
        eq(bin(f).toString('latin1'), A + '\n' + B + '\n');
        eq(mode(f), 0o644);
        eq(val(fs.readFileSync(f, 'latin1'), 'panel_yield_slots'), '0x202');
        eq(val(fs.readFileSync(f, 'latin1'), 'panel_yield_ms'), '1500');
        eq(fs.readdirSync(path.dirname(f)), ['cluster-render.local.conf']);
        ok(/next head-unit start/.test(r.status), r.status);
    });

    await test('an owner\'s file: every byte kept after the lines added at the top; mode kept', () => {
        const f = setup();
        fs.writeFileSync(f, OWNER);
        fs.chmodSync(f, 0o640);
        const r = lc.ensure(f);
        ok(r.changed && !r.created, JSON.stringify(r));
        const out = bin(f);
        const head = Buffer.from(A + '\n' + B + '\n', 'latin1');
        ok(out.slice(0, head.length).equals(head), out.toString('latin1'));
        ok(out.slice(head.length).equals(OWNER), 'the owner\'s bytes after them, unchanged');
        eq(mode(f), 0o640);
        const t = out.toString('latin1');
        eq(val(t, 'panel_yield_slots'), '0x202');
        eq(val(t, 'hud_yield_slots'), '0x322');
        eq(lc.parse(t).error, null);
        eq(fs.readdirSync(path.dirname(f)), ['cluster-render.local.conf']);
    });

    await test('a CRLF file: the lines added with CRLF', () => {
        const f = setup();
        fs.writeFileSync(f, 'upload_kb_per_s = 4000\r\nfade_ms = 300\r\n');
        lc.ensure(f);
        eq(fs.readFileSync(f, 'latin1'), A + '\r\n' + B + '\r\n' + 'upload_kb_per_s = 4000\r\nfade_ms = 300\r\n');
    });

    await test('an empty file: the two lines', () => {
        const f = setup();
        fs.writeFileSync(f, '');
        ok(lc.ensure(f).changed);
        eq(fs.readFileSync(f, 'latin1'), A + '\n' + B + '\n');
    });

    await test('a key the owner sets is not added, and keeps the owner\'s value', () => {
        const f = setup();
        const own = 'fade_ms = 300\npanel_yield_ms=2000 # mine\n';
        fs.writeFileSync(f, own);
        const r = lc.ensure(f);
        eq(r.added, ['panel_yield_slots']);
        eq(fs.readFileSync(f, 'latin1'), A + '\n' + own);
        eq(val(fs.readFileSync(f, 'latin1'), 'panel_yield_ms'), '2000');
    });

    await test('a key the owner sets with += or empty counts as set', () => {
        const f = setup();
        const own = '  panel_yield_slots   += 0x201\npanel_yield_ms =\n';
        fs.writeFileSync(f, own);
        const ino = fs.statSync(f).ino;
        const r = lc.ensure(f);
        ok(!r.changed && /owner/.test(r.status), JSON.stringify(r));
        eq(fs.readFileSync(f, 'latin1'), own);
        eq(fs.statSync(f).ino, ino, 'not written again');
    });

    await test('an owner line further down wins over ours (the owner adds one later)', () => {
        const f = setup();
        lc.ensure(f);
        fs.appendFileSync(f, 'panel_yield_slots = 0x202,0x201\n');
        eq(val(fs.readFileSync(f, 'latin1'), 'panel_yield_slots'), '0x202,0x201');
        ok(!lc.ensure(f).changed);
    });

    await test('a second run changes nothing (same bytes, same inode)', () => {
        const f = setup();
        fs.writeFileSync(f, OWNER);
        lc.ensure(f);
        const before = bin(f), ino = fs.statSync(f).ino;
        const r = lc.ensure(f);
        ok(!r.changed && /the lines of this tool/.test(r.status), JSON.stringify(r));
        ok(bin(f).equals(before));
        eq(fs.statSync(f).ino, ino);
    });

    await test('a line cluster-render refuses: left as it is', () => {
        const f = setup();
        fs.writeFileSync(f, 'fade_ms = 300\noops\n');
        const r = lc.ensure(f);
        ok(!r.changed && /:2 is a line cluster-render refuses/.test(r.status), r.status);
        eq(fs.readFileSync(f, 'latin1'), 'fade_ms = 300\noops\n');
    });

    await test('a symlink: left as it is, its target too', () => {
        const f = setup();
        const target = path.join(path.dirname(f), 'elsewhere.conf');
        fs.writeFileSync(target, 'fade_ms = 300\n');
        fs.symlinkSync(target, f);
        const r = lc.ensure(f);
        ok(!r.changed && /symlink/.test(r.status), r.status);
        eq(fs.readFileSync(target, 'latin1'), 'fade_ms = 300\n');
        ok(fs.lstatSync(f).isSymbolicLink());
        ok(!lc.remove(f).changed);
    });

    await test('cluster-render\'s folder missing: nothing made', () => {
        const d = tmpdir('conf');
        const f = path.join(d, 'cluster-render', 'cluster-render.local.conf');
        const r = lc.ensure(f);
        ok(!r.changed && /missing/.test(r.status), r.status);
        ok(!fs.existsSync(path.dirname(f)));
    });

    await test('a new file a dead writer left is removed; one of a running writer stays', () => {
        const f = setup();
        const stale = path.join(path.dirname(f), '.cluster-render.local.conf.fullview-4194303-00c0ffee.tmp');
        const live = path.join(path.dirname(f), '.cluster-render.local.conf.fullview-' + process.pid + '-00c0ffee.tmp');
        fs.writeFileSync(stale, 'x');
        fs.writeFileSync(live, 'x');
        lc.ensure(f);
        ok(!fs.existsSync(stale) && fs.existsSync(live));
    });

    await test('removal: the owner\'s file back byte for byte, mode kept', () => {
        const f = setup();
        fs.writeFileSync(f, OWNER);
        fs.chmodSync(f, 0o600);
        lc.ensure(f);
        const r = lc.remove(f);
        ok(r.changed && r.removed === 2 && !r.deleted, JSON.stringify(r));
        ok(bin(f).equals(OWNER), bin(f).toString('latin1'));
        eq(mode(f), 0o600);
        ok(!lc.remove(f).changed, 'a second removal: nothing');
        eq(fs.readdirSync(path.dirname(f)), ['cluster-render.local.conf']);
    });

    await test('removal: a CRLF file back byte for byte; one key of ours only', () => {
        const f = setup();
        const own = 'panel_yield_ms = 2000\r\nfade_ms = 300';
        fs.writeFileSync(f, own);
        lc.ensure(f);
        eq(fs.readFileSync(f, 'latin1'), A + '\r\n' + own);
        lc.remove(f);
        eq(fs.readFileSync(f, 'latin1'), own);
    });

    await test('removal: the file the tool made, holding only its lines, removed', () => {
        const f = setup();
        lc.ensure(f);
        const r = lc.remove(f);
        ok(r.changed && r.deleted, JSON.stringify(r));
        ok(!fs.existsSync(f));
        eq(fs.readdirSync(path.dirname(f)), []);
    });

    await test('removal: only the exact lines, wherever they are; an owner\'s look-alike and an edited line stay', () => {
        const f = setup();
        const lookAlike = 'panel_yield_slots = 0x202\n' +                      // the owner's own, no mark
            A.replace('0x202', '0x203') + '\n' +                             // ours, its value changed by the owner
            '# ' + B + '\n' +                                                // ours, commented out by the owner
            ' ' + B + '\n';                                                  // ours, indented
        const text = 'fade_ms = 300\n' + A + '\n' + lookAlike + B;          // ours moved down, the last without a line end
        fs.writeFileSync(f, text);
        const r = lc.remove(f);
        ok(r.removed === 2, JSON.stringify(r));
        eq(fs.readFileSync(f, 'latin1'), 'fade_ms = 300\n' + lookAlike);
    });

    await test('removal: the file missing, or no line of ours: nothing written', () => {
        const f = setup();
        ok(!lc.remove(f).changed && !fs.existsSync(f));
        fs.writeFileSync(f, 'fade_ms = 300\n');
        const ino = fs.statSync(f).ino;
        ok(!lc.remove(f).changed);
        eq(fs.statSync(f).ino, ino);
    });

    done();
})();
