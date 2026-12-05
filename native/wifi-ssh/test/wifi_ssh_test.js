// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* wifi_ssh.js against a fake nft holding the two chains, and its relay over
 * real TCP on loopback.  node native/wifi-ssh/test/wifi_ssh_test.js */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { EventEmitter } = require('events');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wifi-ssh-'));
Object.assign(process.env, {
    WIFI_SSH_DIR: path.join(TMP, 'shm'),
    WIFI_SSH_STATE: path.join(TMP, 'state.json'),
    WIFI_SSH_GROUP: '',
    WIFI_SSH_LEASE: path.join(TMP, 'lease.json'),
    WIFI_SSH_UPLINK_STATUS: path.join(TMP, 'uplink.json'),
    WIFI_SSH_RELAY_PORT: String(20000 + Math.floor(Math.random() * 20000)),
    WIFI_SSH_CHECK_MS: '60',
    WIFI_SSH_REQUEST_MS: '20'
});
const w = require('../wifi_ssh.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0, passed = 0;
function ok(what, cond, detail) {
    if (cond) { passed++; return; }
    failed++;
    console.log('FAIL ' + what + (detail ? '\n' + detail : ''));
}

/* A fake nft: chains by "family table chain", each a list of rule texts. */
function fakeNft(chains) {
    let handle = 100;
    const h = new Map();
    const id = (r) => { if (!h.has(r)) h.set(r, String(handle++)); return h.get(r); };
    const calls = [];
    const nft = (args) => {
        calls.push(args.join(' '));
        const key = (a) => a.slice(0, 3).join(' ');
        if (args[0] === '-a' && args[1] === 'list') {
            const k = key(args.slice(3));
            if (!chains[k]) {
                const e = new Error('nft: No such file or directory');
                e.absent = true;
                return Promise.reject(e);
            }
            const [fam, tab, ch] = k.split(' ');
            return Promise.resolve(`table ${fam} ${tab} { # handle 1\n\tchain ${ch} { # handle 2\n\t\ttype filter hook input priority filter; policy accept;\n` +
                chains[k].map((r) => `\t\t${r} # handle ${id(r)}\n`).join('') + '\t}\n}\n');
        }
        if (args[0] === 'insert') {
            const k = key(args.slice(2));
            chains[k].unshift(args.slice(5).join(' '));
            return Promise.resolve('');
        }
        if (args[0] === 'delete') {
            const k = key(args.slice(2));
            const hd = args[args.length - 1];
            chains[k] = chains[k].filter((r) => id(r) !== hd);
            return Promise.resolve('');
        }
        return Promise.reject(new Error('unexpected nft ' + args.join(' ')));
    };
    nft.calls = calls;
    return nft;
}

const UPLINK_RULES = (i) => [
    `iifname "${i}" meta nfproto ipv4 ct state established,related accept`,
    `iifname "${i}" udp sport 67 udp dport 68 accept`,
    `iifname "${i}" counter packets 0 bytes 0 drop`
];

(async function () {
    /* sshTarget */
    const head = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
    const line = (addr, st) => `   0: ${addr} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000     0        0 1 1 0 100 0 0 10 0\n`;
    ok('sshd on every address: loopback', w.sshTarget(head + line('00000000:0016', '0A'), '') === '127.0.0.1');
    ok('sshd on ENET and the hotspot only: its first address',
        w.sshTarget(head + line('F06DFEA9:0016', '0A') + line('61DE10AC:0016', '0A'), '') === '169.254.109.240');
    ok('a connection to :22 is not a listener', w.sshTarget(head + line('F06DFEA9:0016', '01'), '') === '127.0.0.1');
    ok('sshd on IPv6 ::: loopback',
        w.sshTarget(head, head + line('00000000000000000000000000000000:0016', '0A')) === '127.0.0.1');

    /* ensure: one rule per guarded interface, at the top of both chains */
    const chains = {
        'inet mgu_uplink input': UPLINK_RULES('wlan0'),
        'ip filter input': ['iifname "wlan_bridge" tcp dport 8475 accept comment "waze-on-cluster-logs"', 'ct state established,related accept', 'counter drop']
    };
    const nft = fakeNft(chains);
    let ifs = await w.ensure(nft);
    ok('the interface mgu-uplink guards', JSON.stringify(ifs) === '["wlan0"]', JSON.stringify(ifs));
    const want = `iifname "wlan0" tcp dport { 22, ${w.RELAY_PORT} } accept comment "wifi-ssh"`;
    ok('mgu_uplink input: ours at the top', chains['inet mgu_uplink input'][0] === want, chains['inet mgu_uplink input'].join('\n'));
    ok('ip filter input: ours at the top', chains['ip filter input'][0] === want, chains['ip filter input'].join('\n'));
    const n = nft.calls.length;
    await w.ensure(nft);
    ok('kept as they are: no insert, no delete', nft.calls.slice(n).every((c) => /^-a list/.test(c)), nft.calls.slice(n).join('\n'));
    ok('one rule each', chains['inet mgu_uplink input'].filter((r) => r === want).length === 1 &&
        chains['ip filter input'].filter((r) => r === want).length === 1);

    /* mgu-uplink writes its table anew on another interface */
    chains['inet mgu_uplink input'] = UPLINK_RULES('vethuplink');
    ifs = await w.ensure(nft);
    const want2 = want.replace('wlan0', 'vethuplink');
    ok('the new interface', JSON.stringify(ifs) === '["vethuplink"]', JSON.stringify(ifs));
    ok('mgu_uplink input: put back for it', chains['inet mgu_uplink input'][0] === want2, chains['inet mgu_uplink input'].join('\n'));
    ok('ip filter input: the old one gone, the new one there', chains['ip filter input'][0] === want2 &&
        !chains['ip filter input'].includes(want), chains['ip filter input'].join('\n'));
    ok('the logs rule left alone', chains['ip filter input'].some((r) => /waze-on-cluster-logs/.test(r)));

    /* no uplink: nothing open */
    delete chains['inet mgu_uplink input'];
    ifs = await w.ensure(nft);
    ok('without the mgu_uplink table: none', JSON.stringify(ifs) === '[]', JSON.stringify(ifs));
    ok('ip filter input: ours removed', !chains['ip filter input'].some((r) => /wifi-ssh/.test(r)), chains['ip filter input'].join('\n'));

    /* close */
    chains['inet mgu_uplink input'] = UPLINK_RULES('wlan0');
    await w.ensure(nft);
    await w.close(nft);
    ok('close: none of ours left', !chains['inet mgu_uplink input'].concat(chains['ip filter input']).some((r) => /wifi-ssh/.test(r)));
    ok('close: theirs kept', chains['inet mgu_uplink input'].length === 3 && chains['ip filter input'].length === 3);

    /* the relay */
    const sshd = net.createServer((s) => { s.write('SSH-2.0-fake\r\n'); s.on('data', (d) => s.write('echo:' + d)); });
    await new Promise((r) => sshd.listen(0, '127.0.0.1', r));
    const logs = [];
    // the relay connects to SSH_PORT; this fake listens elsewhere, so point
    // the relay's target at it through a tiny forward of our own
    const fwd = net.createServer((a) => { const b = net.connect(sshd.address().port, '127.0.0.1'); a.pipe(b); b.pipe(a); });
    await new Promise((r) => fwd.listen(0, '127.0.0.1', r));
    const origConnect = net.connect;
    net.connect = (port, host) => origConnect(port === 22 ? fwd.address().port : port, host);
    const relay = w.relay(0, (l) => logs.push(l), () => '127.0.0.1');
    await new Promise((r) => relay.on('listening', r));
    const got = await new Promise((resolve) => {
        const c = origConnect(relay.address().port, '127.0.0.1');
        let buf = '';
        c.on('data', (d) => {
            buf += d;
            if (buf === 'SSH-2.0-fake\r\n') c.write('hi');
            if (/echo:hi$/.test(buf)) { c.end(); resolve(buf); }
        });
    });
    net.connect = origConnect;
    ok('relay: both ways to the sshd', got === 'SSH-2.0-fake\r\necho:hi', JSON.stringify(got));
    ok('relay: logged', logs.some((l) => /relay on port \d+/.test(l)), logs.join('\n'));
    relay.close(); fwd.close(); sshd.close();

    /* run: the switch, the status, the request */
    fs.writeFileSync(process.env.WIFI_SSH_LEASE, JSON.stringify({ interface: 'wlan0', ip: '192.168.0.57', prefix: 24 }));
    fs.writeFileSync(process.env.WIFI_SSH_UPLINK_STATUS, JSON.stringify({ device: { kind: 'wifi', name: 'Home' }, state: 'online',
        wifi: { ssid: 'Home', link: 'online' } }));
    const rc = { 'inet mgu_uplink input': UPLINK_RULES('wlan0'), 'ip filter input': ['counter drop'] };
    const rnft = fakeNft(rc);
    const sig = new EventEmitter();
    const rlog = [];
    const done = w.run(rnft, (l) => rlog.push(l), sig);
    await sleep(200);
    const st = () => JSON.parse(fs.readFileSync(path.join(process.env.WIFI_SSH_DIR, 'status.json'), 'utf8'));
    let s1 = st();
    ok('run: on at start without a saved switch', s1.on === true && JSON.stringify(s1.open) === '["wlan0"]', JSON.stringify(s1));
    ok('run: the status says where', s1.ip === '192.168.0.57' && s1.network === 'Home' && s1.kind === 'wifi' && s1.interface === 'wlan0' &&
        JSON.stringify(s1.ports) === JSON.stringify([22, w.RELAY_PORT]) && Date.now() - s1.updated < 1000, JSON.stringify(s1));
    ok('run: the rules in', rc['inet mgu_uplink input'][0].includes('wifi-ssh') && rc['ip filter input'][0].includes('wifi-ssh'));
    ok('run: logged where', rlog.some((l) => /open on wlan0 \(Home\): ssh root@192\.168\.0\.57/.test(l)), rlog.join('\n'));
    const relayUp = () => new Promise((r) => { const c = net.connect(w.RELAY_PORT, '127.0.0.1'); c.on('connect', () => { c.destroy(); r(true); }); c.on('error', () => r(false)); });
    ok('run: the relay listens while on', await relayUp());
    fs.writeFileSync(path.join(process.env.WIFI_SSH_DIR, 'request'), 'off');
    await sleep(200);
    s1 = st();
    ok('run: off by the app', s1.on === false && s1.open.length === 0, JSON.stringify(s1));
    ok('run: off: none of ours', !rc['inet mgu_uplink input'].concat(rc['ip filter input']).some((r) => /wifi-ssh/.test(r)));
    ok('run: off: saved', JSON.parse(fs.readFileSync(process.env.WIFI_SSH_STATE, 'utf8')).on === false);
    ok('run: off: the request taken', !fs.existsSync(path.join(process.env.WIFI_SSH_DIR, 'request')));
    ok('run: off: no relay', !(await relayUp()));
    const n2 = rnft.calls.length;
    await sleep(200);
    ok('run: off: nft left alone', rnft.calls.length === n2, rnft.calls.slice(n2).join('\n'));
    fs.writeFileSync(path.join(process.env.WIFI_SSH_DIR, 'request'), 'on');
    await sleep(200);
    s1 = st();
    ok('run: on again', s1.on === true && rc['ip filter input'][0].includes('wifi-ssh') && await relayUp(), JSON.stringify(s1));
    sig.emit('SIGTERM');
    await done;
    ok('run: SIGTERM removes the rules', !rc['inet mgu_uplink input'].concat(rc['ip filter input']).some((r) => /wifi-ssh/.test(r)));
    ok('run: SIGTERM keeps the switch', JSON.parse(fs.readFileSync(process.env.WIFI_SSH_STATE, 'utf8')).on === true);

    console.log(`${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
