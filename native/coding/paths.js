// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const path = require('path');
function paths(env) {
    env = env || process.env;
    const root = env.CODING_ROOT || '/var/opt/coding';
    return {
        root,
        db: path.join(root, 'db'),
        state: path.join(root, 'state'),
        backups: path.join(root, 'backups'),
        log: path.join(root, 'log'),
        run: env.CODING_RUN || '/dev/shm/coding',
        lock: env.CODING_LOCK || '/run/coding.lock',
        hmictl: env.CODING_HMICTL || '/var/opt/iteriodev-comfort/current/hmictl',
        group: env.CODING_GROUP === undefined ? 'tm_oap_app' : env.CODING_GROUP
    };
}
module.exports = { paths };
