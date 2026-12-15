// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* cluster-render's local conf, the owner's settings
 * (/var/opt/cluster-render/cluster-render.local.conf): FullView's two
 * lines in it, added and taken out again.
 *
 * FullView shows the map over the whole cluster on cluster-render's panel
 * target. The steering wheel's phone and media lists show in slot 0x202;
 * asking for the panel again while they show closed them after about a
 * second (seen on a G05). With panel_yield_slots = 0x202 the panel steps
 * aside while they show and is asked for again panel_yield_ms after they go
 * (cluster-render.conf, the HUD's hud_yield_slots). cluster-render reads the
 * file only when it starts, so the lines take effect at its next start (the
 * next head-unit start).
 *
 * How cluster-render reads it (native/cluster-render/src/config.cpp
 * Config::load, settings.cpp load_option), which parseLine mirrors:
 *   - only when it exists (access F_OK); then it must be readable by
 *     cluster-render's user (hmi_5000), or the service stops (exit 2);
 *     no owner or mode is checked, a symlink is followed;
 *   - line by line on '\n' (std::getline); a last line without one is
 *     read too;
 *   - everything from the first '#' on a line is a comment, wherever it is
 *     (a value cannot hold '#');
 *   - the rest trimmed of ' ', '\t' and '\r' (CRLF lines read as LF); an
 *     empty line skipped;
 *   - key = value, or key += a,b (each entry the list lacks, after a
 *     comma); key and value trimmed; a line without '=' or an unknown key
 *     stops the service (exit 2);
 *   - a key set again replaces the earlier value: the last line wins.
 *
 * ensure() adds each of FullView's keys the file does not set (= or +=,
 * anywhere in it), as one line from LINES, at the top of the file, so a
 * line of the owner's further down always wins over it. Every byte of the
 * file stays as it was after those lines; they take the file's line end
 * (CRLF when its first line ends so). A missing file is made, root's,
 * 0644, as cluster-render (hmi_5000) reads it. A file that is not a regular
 * one (a symlink: written through, it would become a file) or that has a
 * line cluster-render refuses (no '=') is left as it is. remove() takes out
 * exactly the lines that are one of LINES, byte for byte, wherever they
 * are, and nothing else; a file left empty is removed (cluster-render
 * reads a missing local conf as an empty one). Both write a new file
 * beside it and rename it over, with the owner and mode it had, fsynced.
 *
 * Node 8 on the unit. No dependencies.
 */
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');

var FILE = '/var/opt/cluster-render/cluster-render.local.conf';

/* FullView's keys, the value each needs, and the line it is written as.
 * The comment after '#' marks the line as the tool's: remove() takes out
 * these exact lines only. A line the owner changed (its value or its
 * comment) is theirs and stays. Keep the texts of earlier releases in
 * OLD_LINES, so a removal still finds them. */
var KEYS = ['panel_yield_slots', 'panel_yield_ms'];
var VALUES = { panel_yield_slots: '0x202', panel_yield_ms: '1500' };
var LINES = {
    panel_yield_slots: 'panel_yield_slots = 0x202 # fullview: the panel steps aside for the steering wheel\'s lists (removed with the tool)',
    panel_yield_ms: 'panel_yield_ms = 1500 # fullview: and comes back 1.5 s after they go (removed with the tool)'
};
var OLD_LINES = [];
/* cluster-render's built-in values (settings.cpp define_keys). */
var DEFAULTS = { panel_yield_slots: '', panel_yield_ms: '1500' };

function trim(s) { return s.replace(/^[ \t\r]+|[ \t\r]+$/g, ''); }

/* One line as Config::load reads it: null for nothing (empty, a comment),
 * { key, value, append }, or { error } for one it refuses whatever the key. */
function parseLine(line) {
    var hash = line.indexOf('#');
    if (hash >= 0) line = line.slice(0, hash);
    line = trim(line);
    if (!line) return null;
    var eq = line.indexOf('=');
    if (eq < 0) return { error: 'expected key=value: ' + line };
    var key = trim(line.slice(0, eq));
    var append = key.length > 0 && key.charAt(key.length - 1) === '+';
    if (append) key = trim(key.slice(0, -1));
    return { key: key, value: trim(line.slice(eq + 1)), append: append };
}

/* The lines std::getline gives: split on '\n', a last empty piece (the
 * file ends with '\n', or is empty) none. */
function lines(text) {
    var l = text.split('\n');
    if (l[l.length - 1] === '') l.pop();
    return l;
}

/* Every pair in text, each with its line number; { error, n } at the first
 * line cluster-render refuses whatever its key. */
function parse(text) {
    var out = [], ls = lines(text);
    for (var i = 0; i < ls.length; i++) {
        var p = parseLine(ls[i]);
        if (!p) continue;
        if (p.error) return { pairs: out, error: p.error, n: i + 1 };
        p.n = i + 1;
        out.push(p);
    }
    return { pairs: out, error: null };
}

/* A list's entries as std::getline(',') gives them: a last empty one none. */
function entries(value) {
    var e = value.split(',');
    if (e[e.length - 1] === '') e.pop();
    return e;
}

/* key's value once every line of text is read over def (Config::set). */
function effective(text, key, def) {
    var cur = def;
    parse(text).pairs.forEach(function (p) {
        if (p.key !== key) return;
        if (!p.append) { cur = p.value; return; }
        entries(p.value).forEach(function (e) {
            e = trim(e);
            var have = e === '' || entries(cur).some(function (c) { return trim(c) === e; });
            if (!have) cur += (trim(cur) === '' ? '' : ',') + e;
        });
    });
    return cur;
}

/* A new file beside file is .<name>.fullview-<pid>-<random>.tmp. */
function tmpName(file) {
    return path.join(path.dirname(file), '.' + path.basename(file) + '.fullview-' + process.pid + '-' +
        crypto.randomBytes(4).toString('hex') + '.tmp');
}
function alive(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
/* Removes the new files beside file that a process no longer running left
 * (a power cut or a kill mid-write); one being written stays. */
function dropStaleTmp(file) {
    var re = new RegExp('^\\.' + path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.fullview-(\\d+)-[0-9a-f]+\\.tmp$');
    var names = [];
    try { names = fs.readdirSync(path.dirname(file)); } catch (e) { return; }
    names.forEach(function (n) {
        var m = re.exec(n);
        if (m && !alive(Number(m[1]))) try { fs.unlinkSync(path.join(path.dirname(file), n)); } catch (e) { /* left */ }
    });
}

/* data as file, whole or not at all: a new file beside it (O_EXCL, so never
 * a link someone planted), mode set on it and, as root, uid and gid,
 * written, fsynced, renamed over file, then the folder fsynced. */
function writeAtomic(file, data, mode, uid, gid) {
    var tmp = tmpName(file), fd = null, made = false;
    try {
        fd = fs.openSync(tmp, 'wx', mode);
        made = true;
        if (uid !== undefined && process.getuid && process.getuid() === 0) fs.fchownSync(fd, uid, gid);
        fs.fchmodSync(fd, mode);
        for (var off = 0; off < data.length;) off += fs.writeSync(fd, data, off, data.length - off);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tmp, file);
        made = false;
    } catch (e) {
        if (fd !== null) try { fs.closeSync(fd); } catch (e2) { /* failing already */ }
        if (made) try { fs.unlinkSync(tmp); } catch (e2) { /* best effort */ }
        throw e;
    }
    syncDir(path.dirname(file));
}
function syncDir(dir) {
    var fd = null;
    try { fd = fs.openSync(dir, 'r'); fs.fsyncSync(fd); } catch (e) { /* not every file system */ }
    if (fd !== null) try { fs.closeSync(fd); } catch (e) { /* done */ }
}

/* The file as it is: { st, text } (text in latin1, one char per byte, so
 * it is written back byte for byte), { missing: true }, or { skip: why }. */
function read(file) {
    var st;
    try { st = fs.lstatSync(file); } catch (e) {
        if (e.code === 'ENOENT') return { missing: true };
        return { skip: file + ': ' + (e.code || e.message) };
    }
    if (st.isSymbolicLink()) return { skip: file + ' is a symlink; left as it is' };
    if (!st.isFile()) return { skip: file + ' is not a regular file; left as it is' };
    try { return { st: st, text: fs.readFileSync(file).toString('latin1') }; } catch (e) {
        return { skip: file + ': ' + (e.code || e.message) };
    }
}

/* Adds each of KEYS the file does not set. { changed, added: [keys],
 * created, status }; throws only when writing fails. */
function ensure(file) {
    file = file || FILE;
    var dir = path.dirname(file);
    if (!fs.existsSync(dir)) return { changed: false, added: [], status: dir + ' is missing (cluster-render not installed?); nothing written' };
    dropStaleTmp(file);
    var r = read(file);
    if (r.skip) return { changed: false, added: [], status: r.skip };
    var text = r.missing ? '' : r.text;
    var p = parse(text);
    if (p.error) {
        return { changed: false, added: [], status: file + ':' + p.n + ' is a line cluster-render refuses (' + p.error +
            '); left as it is' };
    }
    var set = {};
    p.pairs.forEach(function (x) { set[x.key] = true; });
    var add = KEYS.filter(function (k) { return !set[k]; });
    if (!add.length) {
        var own = KEYS.filter(function (k) { return lines(text).map(stripEnd).indexOf(LINES[k]) < 0; });
        return { changed: false, added: [], status: 'cluster-render\'s local conf sets ' + KEYS.join(' and ') +
            (own.length ? ' (' + own.join(', ') + ' the owner\'s, kept)' : ' (the lines of this tool)') };
    }
    var nl = text.indexOf('\n');
    var eol = nl > 0 && text.charAt(nl - 1) === '\r' ? '\r\n' : '\n';
    var out = add.map(function (k) { return LINES[k] + eol; }).join('') + text;
    /* What cluster-render will read: the keys added at their values, and
     * every line it read before still there, after them. */
    var check = parse(out);
    if (check.error || out.slice(out.length - text.length) !== text ||
        add.some(function (k) { return effective(out, k, DEFAULTS[k]) !== VALUES[k]; })) {
        throw new Error('the lines for ' + file + ' would not read as ' + add.join(', ') + ' (a bug); nothing written');
    }
    var mode = r.missing ? 420 /* 0644 */ : r.st.mode & 4095;
    writeAtomic(file, Buffer.from(out, 'latin1'), mode, r.missing ? undefined : r.st.uid, r.missing ? undefined : r.st.gid);
    return { changed: true, added: add, created: !!r.missing,
        status: (r.missing ? 'made ' : 'added to ') + file + ': ' + add.map(function (k) { return k + ' = ' + VALUES[k]; }).join(', ') +
            '; cluster-render takes it at its next start (the next head-unit start)' };
}

/* A line's text without its end ('\n', and a '\r' before it). */
function stripEnd(l) { return l.charAt(l.length - 1) === '\r' ? l.slice(0, -1) : l; }

/* Takes out every line that is one of LINES or OLD_LINES exactly, and
 * nothing else. { changed, removed (lines), deleted, status }; throws only
 * when writing fails. */
function remove(file) {
    file = file || FILE;
    dropStaleTmp(file);
    var r = read(file);
    if (r.missing) return { changed: false, removed: 0, status: file + ' is missing; nothing to take out' };
    if (r.skip) return { changed: false, removed: 0, status: r.skip };
    var mine = KEYS.map(function (k) { return LINES[k]; }).concat(OLD_LINES);
    var pieces = r.text.match(/[^\n]*\n|[^\n]+$/g) || [];
    var removed = 0;
    var kept = pieces.filter(function (piece) {
        var l = piece.charAt(piece.length - 1) === '\n' ? piece.slice(0, -1) : piece;
        if (mine.indexOf(stripEnd(l)) < 0) return true;
        removed++;
        return false;
    });
    if (!removed) return { changed: false, removed: 0, status: 'no line of this tool in ' + file };
    var out = kept.join('');
    if (out === '') {
        fs.unlinkSync(file);
        syncDir(path.dirname(file));
        return { changed: true, removed: removed, deleted: true, status: 'took this tool\'s ' + removed + ' line(s) out of ' + file +
            ', which held nothing else: removed' };
    }
    writeAtomic(file, Buffer.from(out, 'latin1'), r.st.mode & 4095, r.st.uid, r.st.gid);
    return { changed: true, removed: removed, deleted: false, status: 'took this tool\'s ' + removed + ' line(s) out of ' + file };
}

module.exports = {
    FILE: FILE, KEYS: KEYS, VALUES: VALUES, LINES: LINES, DEFAULTS: DEFAULTS,
    parseLine: parseLine, parse: parse, effective: effective, ensure: ensure, remove: remove, writeAtomic: writeAtomic,
    dropStaleTmp: dropStaleTmp
};
