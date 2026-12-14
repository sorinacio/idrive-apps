// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * service.js - a kit app's link to its root tool: the tool's status.json, and a request written by rename (a temp
 * file, then rename onto <run>/request), which is how the tools read one. Node 8.
 *
 *   const svc = link('/dev/shm/app-startup');
 *   svc.read()        -> { text, status }   text: the file as read (null: none); status: parsed, or null
 *   svc.send(request) -> true when written
 */
const fs = require('fs');
const path = require('path');

function link(run, o) {
    const f = (o && o.fs) || fs;
    return {
        read() {
            let text = null;
            try { text = f.readFileSync(path.join(run, 'status.json'), 'utf8'); } catch (e) { return { text: null, status: null }; }
            try { return { text, status: JSON.parse(text) }; } catch (e) { return { text, status: null }; }
        },
        send(request) {
            const tmp = path.join(run, 'request.' + process.pid + '.tmp');
            try {
                f.writeFileSync(tmp, JSON.stringify(request));
                f.renameSync(tmp, path.join(run, 'request'));
                return true;
            } catch (e) {
                try { f.unlinkSync(tmp); } catch (x) { /* never written */ }
                return false;
            }
        },
    };
}

module.exports = { link };
