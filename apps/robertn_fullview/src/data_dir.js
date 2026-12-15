// SPDX-License-Identifier: GPL-3.0-or-later
/* The app's own data folder, /var/opt/public/oap/oap_<uid>/data, as the
 * head unit gives every app one (its home is oap_<uid>): the setting
 * (fullview.js) and the on-board computer's page (bc_widget.js) are kept
 * there, each written whole by rename (writeKept), the folder made first
 * when it is not there yet. Node 8. */
'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = `/var/opt/public/oap/oap_${typeof process.getuid === 'function' ? process.getuid() : 'x'}/data`;

function writeKept(file, text) {
    try {
        fs.mkdirSync(path.dirname(file));
    } catch (e) {
        if (e.code !== 'EEXIST') throw e;
    }
    fs.writeFileSync(file + '.tmp', text);
    fs.renameSync(file + '.tmp', file);
}

module.exports = { DATA_DIR, writeKept };
