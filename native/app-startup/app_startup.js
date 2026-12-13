#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* app-startup: the App startup app's service.
 *   node app_startup.js boot   the saved settings, before the app manager starts (ExecStartPre)
 *   node app_startup.js run    the loop that serves the app (ExecStart)
 * The run dir is the app's way in: a real directory owned by root, root:<tm_oap_app> 2770; without the group it stays
 * root-only 0700 and the app cannot reach the service, never world-writable. */
const fs = require('fs');
const path = require('path');
const { paths } = require('./paths.js');
const { createService } = require('./service.js');
const { mkdirp } = require('./fsx.js');

function groupId(name, read) {
    if (!name) return null;
    let text;
    try { text = (read || (() => fs.readFileSync('/etc/group', 'utf8')))(); } catch (e) { return null; }
    const line = String(text).split('\n').filter((l) => l.split(':')[0] === name)[0];
    const gid = line ? Number(line.split(':')[2]) : NaN;
    return gid > 0 && gid % 1 === 0 ? gid : null;
}
function prepareRun(p, o) {
    o = o || {};
    const f = o.fs || fs;
    const error = o.error || ((l) => console.error(l));
    [p.root, p.log].forEach(mkdirp);
    f.chmodSync(p.root, 0o755);
    f.chmodSync(p.log, 0o750);
    mkdirp(path.dirname(p.run));
    let s = null;
    try { s = f.lstatSync(p.run); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (s && (s.isSymbolicLink() || !s.isDirectory())) {
        error('app-startup: ' + p.run + ' was not a directory; it is removed');
        f.unlinkSync(p.run);
        s = null;
    } else if (s && s.uid !== 0) {
        const aside = p.run + '.bad.' + Date.now();
        error('app-startup: ' + p.run + ' belonged to uid ' + s.uid + '; it is moved to ' + aside);
        f.renameSync(p.run, aside);
        s = null;
    }
    if (!s) f.mkdirSync(p.run, 0o700);
    s = f.lstatSync(p.run);
    if (s.isSymbolicLink() || !s.isDirectory() || s.uid !== 0) throw new Error(p.run + ' is not a directory owned by root');
    const gid = (o.groupId || groupId)(p.group);
    if (gid === null) {
        f.chownSync(p.run, 0, 0);
        f.chmodSync(p.run, 0o700);
        error('app-startup: no group ' + JSON.stringify(p.group) + ' in /etc/group: ' + p.run +
            ' stays root-only (0700), so the App startup app cannot reach the service');
        return false;
    }
    f.chownSync(p.run, 0, gid);
    f.chmodSync(p.run, 0o2770);
    return true;
}
function serve(svc) {
    let busy = false, stopping = false;
    const timer = setInterval(() => {
        if (busy || stopping) return;
        busy = true;
        svc.tick().catch((e) => console.error('app-startup: ' + e.message)).then(() => { busy = false; });
    }, 500);
    const stop = () => {
        stopping = true;
        clearInterval(timer);
        const end = () => { svc.stop(); process.exit(0); };
        if (!busy) return end();
        const wait = setInterval(() => { if (!busy) { clearInterval(wait); end(); } }, 50);
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    svc.writeStatus();
}
async function main(argv, o) {
    o = o || {};
    const p = paths();
    const make = o.service || ((q) => createService(q));
    if (argv[0] === 'boot') { await make(p).boot(); return 0; }
    if (argv[0] === 'run') { prepareRun(p); serve(make(p)); return null; }
    (o.error || ((l) => console.error(l)))('usage: app_startup.js boot|run');
    return 2;
}
if (require.main === module) {
    main(process.argv.slice(2)).then((code) => { if (code !== null) process.exitCode = code; },
        (e) => { console.error('app-startup: ' + (e && e.stack || e)); process.exitCode = 1; });
}
module.exports = { prepareRun, groupId, main };
