// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The database written by tools/coding-export. Layouts are loaded on demand and cached. */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readJson, hex2 } = require('./fsx.js');

function openDb(dir) {
    const index = readJson(path.join(dir, 'index.json'));
    if (!index) throw new Error('no coding database at ' + dir + ' (run coding-export push)');
    const ecus = readJson(path.join(dir, 'ecus.json'), { addresses: {}, cafd_ecu: {} });
    const catalog = (readJson(path.join(dir, 'catalog.json'), { entries: [] }).entries) || [];
    let keys = null;
    const cache = {};
    return {
        index,
        key(btld) {
            if (!keys) keys = readJson(path.join(dir, 'keys.json'), {});
            return keys[String(btld || '').toUpperCase()] || null;
        },
        layout(id, version) {
            const k = String(id).toUpperCase() + '/' + version;
            if (!(k in cache)) {
                const p = path.join(dir, 'cafd', String(id).toUpperCase(), version + '.json.gz');
                cache[k] = fs.existsSync(p) ? JSON.parse(zlib.gunzipSync(fs.readFileSync(p)).toString('utf8')) : null;
            }
            return cache[k];
        },
        moduleName(addr, cafdIds) {
            for (const id of cafdIds || []) if (ecus.cafd_ecu[id]) return ecus.cafd_ecu[id];
            return ecus.addresses[hex2(addr)] || ecus.addresses[hex2(addr).toLowerCase()] || null;
        },
        /* the module addresses the database names: a scan asks them even when they miss the functional request */
        addresses() {
            return Object.keys(ecus.addresses).map((k) => parseInt(k, 16)).filter((a) => a > 0 && a < 0xff);
        },
        catalog() { return catalog; }
    };
}
module.exports = { openDb };
