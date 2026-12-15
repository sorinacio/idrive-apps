// SPDX-License-Identifier: GPL-3.0-or-later
/* The app's own data folder, /var/opt/public/oap/oap_<uid>/data, as the
 * head unit gives every app one (its home is oap_<uid>): the setting
 * (fullview.js) and the on-board computer's page (bc_widget.js) are kept
 * there. Node 8. */
'use strict';

const DATA_DIR = `/var/opt/public/oap/oap_${typeof process.getuid === 'function' ? process.getuid() : 'x'}/data`;

module.exports = { DATA_DIR };
