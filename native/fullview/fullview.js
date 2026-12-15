#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* fullview: the root part of FullView, the app that shows the phone's map
 * over the whole instrument cluster (cluster-render's panel target), with
 * its text in BMW's own font. Two things the app cannot do itself:
 *
 *   - BMW's font: the head unit's BMWTARG.ttf copied to
 *     /dev/shm/fullview/BMWTARG.ttf (0644, in a root folder, 0755), where
 *     the app reads it (font.js);
 *   - panel_yield_slots = 0x202 and panel_yield_ms = 1500 in cluster-render's
 *     local conf, each unless the owner sets it, so the map steps aside
 *     while the steering wheel's phone and media lists show; cluster-render
 *     takes them at its next start, the next head-unit start
 *     (local_conf.js).
 *
 *   node fullview.js boot        fullview.service, at every start of the
 *                                head unit: the local conf, then the font,
 *                                tried again every FONT_RETRY_MS for up to
 *                                FONT_WINDOW_MS while it cannot be read
 *                                (dataro mounted late); one journal line per
 *                                outcome; exits 0
 *   node fullview.js activate    the deploy tool, as root after each install
 *                                and update: the same, the font tried once
 *   node fullview.js deactivate  the deploy tool, before a removal (and a
 *                                rollback or a downgrade): takes this tool's
 *                                lines out of the local conf, nothing else;
 *                                the font's copy in /dev/shm stays until the
 *                                next start
 *
 * Each hook prints its JSON result as its last stdout line: "status" what
 * it did and, when the local conf changed, "reboot" why a head-unit start
 * is needed (the deploy tool marks one pending and the Store shows it). A
 * hook exits 0 whatever happens: the lines left or missing never keep the
 * head unit from working, and the next start tries again (after an
 * install).
 *
 * FULLVIEW_* in the environment replace the paths and times (the tests).
 * No network, no ports. Node 8 on the unit. No dependencies.
 */
var font = require('./font.js');
var localConf = require('./local_conf.js');

var env = process.env;
var FONTS = env.FULLVIEW_FONTS ? env.FULLVIEW_FONTS.split(':') : font.SOURCES;
var DIR = env.FULLVIEW_DIR || font.DIR;
var LOCAL_CONF = env.FULLVIEW_LOCAL_CONF || localConf.FILE;
var FONT_RETRY_MS = Number(env.FULLVIEW_FONT_RETRY_MS) || 10000;
var FONT_WINDOW_MS = Number(env.FULLVIEW_FONT_WINDOW_MS) || 300000;
var REBOOT = 'panel_yield added to cluster-render\'s local conf; takes effect at the next head-unit start';

function ensureConf() {
    try { return localConf.ensure(LOCAL_CONF); } catch (e) {
        return { changed: false, status: LOCAL_CONF + ' not written: ' + (e.code ? e.code + ' ' : '') + e.message };
    }
}

function boot(log) {
    log('cluster-render\'s local conf: ' + ensureConf().status);
    font.copyWithRetries({ sources: FONTS, dir: DIR, retryMs: FONT_RETRY_MS, windowMs: FONT_WINDOW_MS }, log, function () {});
}

function hook(which) {
    var result = {};
    if (which === 'activate') {
        var c = ensureConf(), f = font.copy({ sources: FONTS, dir: DIR });
        result.status = 'cluster-render\'s local conf: ' + c.status + '; BMW font: ' +
            (f.ok ? (f.copied ? f.from + ' copied to ' + f.to : f.to + ' is ' + f.from + ' already')
                : 'not copied now (' + f.why + '); fullview.service tries again at every start');
        if (c.changed) result.reboot = REBOOT;
    } else {
        try { result.status = localConf.remove(LOCAL_CONF).status; } catch (e) {
            result.status = 'this tool\'s lines could not be taken out of ' + LOCAL_CONF + ' (' + (e.code ? e.code + ' ' : '') +
                e.message + '); they stay, and only make the panel step aside for the steering wheel\'s lists';
        }
    }
    process.stderr.write('fullview ' + which + ': ' + result.status + '\n');
    process.stdout.write(JSON.stringify(result) + '\n');
}

if (require.main === module) {
    var cmd = process.argv[2];
    if (cmd === 'boot') {
        boot(function (line) { console.log('fullview: ' + line); });
    } else if (cmd === 'activate' || cmd === 'deactivate') {
        hook(cmd);
    } else {
        console.error('usage: fullview.js boot|activate|deactivate');
        process.exitCode = 2;
    }
}

module.exports = { boot: boot, hook: hook };
