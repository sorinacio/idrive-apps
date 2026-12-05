// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The page from the SSH over Wi-Fi tool's status (its status.json, written
 * every 3 s while it runs: { on, open, interface, ip, network, kind, ports,
 * updated, error }) and a press the tool has not taken yet.
 *
 *   page(status, now, asked) -> { ticked, enabled, status, address, network }
 *
 * status: the parsed file, or null; asked: true or false while a press is
 * on its way, else null. A status older than STALE_MS: the tool is not
 * running. */

const STALE_MS = 15000;
const ASK_MS = 10000;   /* a press the tool has not taken by then is let go */

function running(s, now) {
    return !!s && typeof s.updated === 'number' && now - s.updated <= STALE_MS;
}

function kindName(kind) {
    return { wifi: 'Wi-Fi', usb: 'USB adapter', usbecm: 'USB stick', rndis: 'phone (USB)', ncm: 'phone (USB)', iphone: 'iPhone (USB)' }[kind] || kind || '';
}

function page(s, now, asked) {
    if (!running(s, now)) {
        return {
            ticked: false, enabled: false,
            status: 'Off: the SSH over Wi-Fi tool is not running',
            address: 'Install it from the Store, then restart the head unit',
            network: ''
        };
    }
    if (asked !== null && asked !== undefined && asked !== s.on) {
        return { ticked: asked, enabled: true, status: asked ? 'Turning on…' : 'Turning off…', address: '', network: '' };
    }
    if (!s.on) {
        return { ticked: false, enabled: true, status: 'Off', address: '', network: '' };
    }
    const ports = (s.ports || [22]).join(' or ');
    const network = s.network ? `Network: ${s.network}${s.kind ? ` (${kindName(s.kind)})` : ''}` : '';
    if (s.error) {
        return { ticked: true, enabled: true, status: `On, but: ${s.error}`, address: '', network };
    }
    if (!s.open || !s.open.length) {
        return { ticked: true, enabled: true, status: 'On, waiting for a network: connect the car to Wi-Fi in the Store',
            address: '', network };
    }
    return {
        ticked: true, enabled: true,
        status: `On: open on ${s.open.join(', ')}`,
        address: s.ip ? `ssh root@${s.ip}  (port ${ports})` : 'Address not known yet',
        network
    };
}

module.exports = { page, running, STALE_MS, ASK_MS };
