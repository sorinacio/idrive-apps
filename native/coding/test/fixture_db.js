// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('../crypto.js');
const svk = require('../svk.js');
const { mkdirp } = require('../fsx.js');
const { contentOf, sysOf } = require('./fake_car.js');
const { key } = require('./fixed_keys.js');

const dg = (did, cls, name, length, hash, group, fields) => ({ did, cls, name, length, hash, group: group || null, fields: fields || [] });
const f = (start, end, mask, name, values) => ({ start, end, mask, name: name || null,
    values: (values || []).map((v) => ({ hex: v[0], label: v[1] || null })) });
function sysDgs(tl, caf, sig) {
    return [dg(tl, 'SYSTEM', 'TL_ID', 5, 'x'), dg(caf, 'SYSTEM', 'CAF_ID', 8, 'x'), dg(sig, 'SYSTEM', 'SIGNATURE', 132, 'x')];
}
const LAYOUTS = {
    l44ED: { cafd: 'cafd_000044ed.caf.008_034_241', id: '000044ED', version: '008_034_241', sign: '3518',
        datagroups: [dg('3510', 'USER', '.', 48, '226c679bbd91a7c1', null,
            [f(11, 11, 0x20, 'FH_KOMFORTSCHLIESSUNG_FB', [['00', 'nicht_aktiv'], ['01', 'aktiv']]), f(11, 11, 0x40, 'FH_KOMFORTSCHLIESSUNG_TAGE', [['00'], ['01']])])]
            .concat(sysDgs('3516', '3517', '3518')) },
    l7083: { cafd: 'cafd_00007083.caf.032_142_002', id: '00007083', version: '032_142_002', sign: '3456',
        datagroups: [dg('3000', 'USER', '.', 10, 'h3000', 'EcuHwConfiguration', [f(0, 0, 0x20, 'HW_OPTION_BODY_LC_WELCOME', [['00'], ['01']])]),
            dg('3070', 'USER', '.', 16, '84d76b1c0e7788da', 'LceConfiguration',
                [f(14, 14, 0x03, 'PIA_DEFAULT_TIPPBLINKEN_AB_2018', [['01'], ['00'], ['02', 'Fuenffachblinken']]), f(0, 1, 0xff, 'BEL_LIN_SUPPLIER_ID', [['7FFF']])])]
            .concat(sysDgs('3454', '3455', '3456')) },
    l3E52: { cafd: 'cafd_00003e52.caf.008_010_128', id: '00003E52', version: '008_010_128', sign: '3016',
        datagroups: [dg('3000', 'USER', '.', 151, 'ef4e8e02f7b1b602', null, [f(0, 0, 0x04, '5_FACH_TIPPBLINKEN', [['00', 'nicht_aktiv'], ['01', 'aktiv']])])]
            .concat(sysDgs('3014', '3015', '3016')) }
};
const CATALOG = { schema: 1, entries: [
    { id: 'comfort_close_key', title: 'Comfort close windows (key)', module: 'BDC_BODY3', cafd: '000044ED', did: '3510', hash: '226c679bbd91a7c1',
        start: 11, end: 11, mask: 32, options: [{ value: 0, label: 'Off' }, { value: 1, label: 'On' }], note: 'Hold the lock button.' },
    { id: 'five_flash_menu', title: 'Comfort turn signal: offer 5 flashes in iDrive', module: 'HU_MGU', cafd: '00003E52', did: '3000', hash: 'ef4e8e02f7b1b602',
        start: 0, end: 0, mask: 4, options: [{ value: 0, label: 'Off' }, { value: 1, label: 'On' }] },
    { id: 'other_layout', title: 'Not on this car', module: 'BDC_BODY3', cafd: '00007083', did: '3070', hash: '0000000000000000',
        start: 0, end: 0, mask: 1, options: [{ value: 0, label: 'Off' }, { value: 1, label: 'On' }] }
] };

function signAll(layouts, pages, k) {
    layouts.forEach((lay) => { pages[sysOf(lay).sig.did] = crypto.signCafd(contentOf(lay, pages), k); });
    return pages;
}

function makeDb(dir) {
    const keys = { bdc: { ncd: key('bdcNcd'), l3: key('bdcL3') }, hu: { ncd: key('huNcd'), l3: key('huL3') } };
    mkdirp(path.join(dir, 'cafd'));
    Object.keys(LAYOUTS).forEach((n) => {
        const lay = LAYOUTS[n];
        mkdirp(path.join(dir, 'cafd', lay.id));
        fs.writeFileSync(path.join(dir, 'cafd', lay.id, lay.version + '.json.gz'), zlib.gzipSync(JSON.stringify(lay)));
    });
    fs.writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ '00005F9E': keys.bdc, '00003F36': keys.hu }), { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'ecus.json'), JSON.stringify({ addresses: { '40': 'BDC_BODY3', '63': 'HU_MGU', '29': 'DSC' }, cafd_ecu: { '00007083': 'BDC_BODY3' } }));
    fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(CATALOG));
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ built_utc: '2026-12-12T00:00:00Z', cafd_files: 3 }));
    function car(o) {
        o = o || {};
        const vin = Buffer.from('WBATESTVIN0TEST01', 'latin1');
        const bdcPages = { '3510': Buffer.alloc(48, 0), '3516': Buffer.alloc(5), '3517': svk.cafIdFor('000044ED', '008_034_241'),
            '3000': Buffer.from('20000000000000000000', 'hex'), '3070': Buffer.from('7fff060a100a0ac92228c70000a80900', 'hex'),
            '3454': Buffer.alloc(5), '3455': svk.cafIdFor('00007083', '032_142_002') };
        bdcPages['3510'][11] = 0xbb;
        const huPages = { '3000': Buffer.alloc(151, 0x11), '3014': Buffer.from('00000054ae', 'hex'), '3015': svk.cafIdFor('00003E52', '008_010_128') };
        huPages['3000'][0] = 0xd8;
        const bdcL = [LAYOUTS.l44ED, LAYOUTS.l7083], huL = [LAYOUTS.l3E52];
        bdcPages['3518'] = Buffer.alloc(132); bdcPages['3456'] = Buffer.alloc(132); huPages['3016'] = Buffer.alloc(132);
        const bdcKey = o.bdcSign || keys.bdc.ncd;   /* the key (and digest) the BDC was coded with, and checks with */
        signAll(bdcL, bdcPages, bdcKey); signAll(huL, huPages, keys.hu.ncd);
        if (o.bdcErased) {
            bdcPages['3517'] = Buffer.from('05ffffffffffffff', 'hex'); bdcPages['3455'] = Buffer.from('05ffffffffffffff', 'hex');
            bdcPages['3518'] = Buffer.alloc(132); bdcPages['3456'] = Buffer.alloc(132);
        }
        const mods = {
            0x40: { btld: '00005F9E', vin, cps: o.bdcErased ? Buffer.alloc(7, 0xff) : Buffer.from('0TEST01', 'latin1'), pages: bdcPages, layouts: bdcL,
                ncd: bdcKey, l3: keys.bdc.l3, silentAfterReset: 2 },
            0x63: { btld: '00003F36', vin, cps: Buffer.from('0TEST01', 'latin1'), pages: huPages, layouts: huL,
                ncd: keys.hu.ncd, l3: keys.hu.l3, refuse: true },
            0x29: { btld: '00001234', vin, cps: Buffer.from('0TEST01', 'latin1'), pages: { '3015': svk.cafIdFor('0000ABCD', '001_002_003') },
                layouts: [{ datagroups: [{ did: '3015', cls: 'SYSTEM', name: 'CAF_ID', length: 8 }] }], ncd: null, l3: null }
        };
        Object.keys(o.patch || {}).forEach((a) => Object.assign(mods[a], o.patch[a]));
        return mods;
    }
    return { keys, layouts: LAYOUTS, car };
}
module.exports = { makeDb, LAYOUTS, CATALOG };
