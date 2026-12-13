// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* Every path the tool uses; STARTUP_* in the environment replaces one (the tests). */
const path = require('path').posix;   /* the head unit's paths, the same on the PC's tests */
function paths(env) {
    env = env || process.env;
    const root = env.STARTUP_ROOT || '/var/opt/app-startup';
    return {
        root,
        settings: path.join(root, 'settings.json'),
        log: path.join(root, 'log'),
        run: env.STARTUP_RUN || '/dev/shm/app-startup',
        oap: env.STARTUP_OAP || '/var/opt/public/oap',
        customApps: env.STARTUP_CUSTOM_APPS || '/var/opt/public/oap/oap_12201/data/custom_apps.json',
        deployLock: env.STARTUP_DEPLOY_LOCK || '/var/opt/mgu-deploy/lock',
        cgroup: env.STARTUP_CGROUP || '/sys/fs/cgroup/memory/oap.slice/nodejs.slice',
        proc: env.STARTUP_PROC || '/proc',
        group: env.STARTUP_GROUP === undefined ? 'tm_oap_app' : env.STARTUP_GROUP
    };
}
module.exports = { paths };
