// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The pages App startup's view test and its previews draw: a status.json each, and what was pressed before. */
function mem(o) {
    return Object.assign({ limitMb: 1000, usageMb: 977, maxMb: 1000, failcnt: 125214, swapMb: 355, memswMb: 2000, availMb: 1595, savedMb: null, bmwMb: 1000,
        choices: [{ mb: 1000, why: null }, { mb: 1100, why: null }, { mb: 1200, why: null }, { mb: 1300, why: null },
            { mb: 1400, why: null }, { mb: 1500, why: 'the head unit would keep under 400 MB free (1595 MB free now)' }] }, o);
}
function app(id, version, now, next, rssMb, swapMb) {
    return { id, version, uid: 12200, now, next, def: now, saved: next !== now ? next : null, running: rssMb > 0, rssMb, swapMb };
}
function status(o) {
    return Object.assign({ updated: 1000, last: null, customApps: { ok: true }, memory: mem(),
        apps: [
            app('ambient_config', '1.4.2', 'autostart', 'autostart', 41, 12),
            app('cluster_themes', '0.9.0', 'autostart', 'autostart', 35, 20),
            app('edrive', '2.0.1', 'autostart', 'manually', 50, 0),
            app('jap_sysmon', '1.0.6', 'autostart', 'autostart', 67, 11),
            app('robertn_coding', '0.1.3', 'manually', 'manually', 0, 0),
            app('robertn_waze_cluster', '0.6.26', 'autostart', 'autostart', 39, 19),
            app('service', '1.3.0', 'autostart', 'autostart', 44, 30),
            app('sys_monitor', '1.0.9', 'manually', 'autostart', 0, 0),
            app('warmup', '1.12.13', 'autostart', 'autostart', 70, 22),
            Object.assign(app('odd', null, 'lum', 'lum', 0, 0), { version: null })] }, o);
}
const SHOTS = [
    { name: 'no-service', status: null },
    { name: 'apps', status: status() },
    { name: 'apps-card', status: status(), setup: (m, s) => m.toggle('robertn_waze_cluster', s) },
    { name: 'apps-asked', status: status(), setup: (m, s) => m.toggle('jap_sysmon', s) },
    { name: 'apps-done', status: status({ last: { id: 'id1', ok: true, message: 'jap_sysmon starts when opened, from the next start of the iDrive' } }),
        setup: (m, s) => m.toggle('jap_sysmon', status()) },
    { name: 'apps-error', status: status({ customApps: { ok: false, error: 'custom_apps.json: Unexpected end of JSON input' } }) },
    { name: 'memory', status: status(), setup: (m) => m.setTab('memory') },
    { name: 'memory-picked', status: status(), setup: (m) => { m.setTab('memory'); m.pick(1200); } },
    { name: 'memory-refused', status: status(), setup: (m) => { m.setTab('memory'); m.pick(1500); } },
    { name: 'memory-kept', status: status({ memory: mem({ limitMb: 1200, savedMb: 1200, usageMb: 1010, maxMb: 1105, failcnt: 0 }) }),
        setup: (m) => m.setTab('memory') },
    { name: 'memory-none', status: status({ memory: null }), setup: (m) => m.setTab('memory') },
];

module.exports = { SHOTS, status, mem };
