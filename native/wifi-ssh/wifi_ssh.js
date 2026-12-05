#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* wifi_ssh — the head unit's root SSH on the network mgu-uplink joined (a
 * home Wi-Fi), switched on and off by the SSH Wi-Fi app. For debugging only:
 * anyone on that network who holds the unit's root key gets in. Remove the
 * tool from the Store when done; its stop takes every rule out.
 *
 *   node wifi_ssh.js run    keeps the switch, the rules and the relay until
 *                           SIGTERM, then removes the rules and exits 0
 *   node wifi_ssh.js close  removes every rule tagged COMMENT (the unit's
 *                           ExecStopPost, however run ended)
 *
 * The switch: on or off in STATE ({"on": true}; on when the file is absent,
 * so an install alone opens it). The app asks through DIR (root:tm_oap_app,
 * 2770, every OAP app has that group): it writes "on" or "off" to
 * DIR/request (by rename); taken within REQUEST_MS, saved, removed.
 *
 * The status, DIR/status.json (0644), rewritten at each check and on each
 * change: { on, open: [interfaces], interface, ip, network, kind, ports,
 * updated (ms), error }. network: the Wi-Fi's name (or the device's), from
 * mgu-uplink's status.json; interface and ip: its lease.
 *
 * While on, for each interface mgu-uplink guards (the iifnames in its table
 * inet mgu_uplink chain input: the uplink's, and the Wi-Fi's while it has
 * it), checked every CHECK_MS (mgu-uplink writes its table anew when an
 * interface or the lease changes, and a ruleset load of the unit's firewall
 * drops ours), one rule tagged COMMENT inserted at the top of:
 *   - inet mgu_uplink input, which drops anything else that comes in there
 *     (the replies leave through its output chain's established accept);
 *   - ip filter input, the unit's own firewall (firewalldz), which drops what
 *     it does not accept.
 *     iifname "<if>" tcp dport { 22, 2222 } accept comment "wifi-ssh"
 * A rule of ours for an interface that is gone is removed. Without the
 * mgu_uplink table (mgu-uplink stopped, no uplink) nothing is open. Off:
 * none of ours, no relay.
 *
 * Port 22 is the unit's sshd itself when it listens on every address. The
 * relay on RELAY_PORT reaches it wherever it listens (its address read from
 * /proc/net/tcp at each connection: 127.0.0.1 for a wildcard), for an sshd
 * bound to the ENET and hotspot addresses only.
 *
 * Node 8 on the unit. No dependencies.
 */
var cp = require('child_process');
var fs = require('fs');
var net = require('net');
var path = require('path');

var COMMENT = 'wifi-ssh';
var SSH_PORT = 22;
var RELAY_PORT = Number(process.env.WIFI_SSH_RELAY_PORT) || 2222;
var CHECK_MS = Number(process.env.WIFI_SSH_CHECK_MS) || 3000;
var REQUEST_MS = Number(process.env.WIFI_SSH_REQUEST_MS) || 1000;
var DIR = process.env.WIFI_SSH_DIR || '/dev/shm/wifi-ssh';
var STATE = process.env.WIFI_SSH_STATE || '/var/opt/wifi-ssh/state.json';
var GROUP = process.env.WIFI_SSH_GROUP === undefined ? 'tm_oap_app' : process.env.WIFI_SSH_GROUP;
var LEASE = process.env.WIFI_SSH_LEASE || '/run/mgu-uplink/lease.json';
var UPLINK_STATUS = process.env.WIFI_SSH_UPLINK_STATUS || '/run/mgu-uplink/status.json';
var PROC_TCP = process.env.WIFI_SSH_PROC_TCP || '/proc/net/tcp';
var PROC_TCP6 = process.env.WIFI_SSH_PROC_TCP6 || '/proc/net/tcp6';
var UPLINK = ['inet', 'mgu_uplink', 'input'];
var UNIT = ['ip', 'filter', 'input'];

function execNft(args) {
    return new Promise(function (resolve, reject) {
        cp.execFile(process.env.WIFI_SSH_NFT || 'nft', args, { timeout: 15000, maxBuffer: 4 << 20 }, function (err, out, stderr) {
            if (!err) { resolve(String(out)); return; }
            var e = new Error('nft ' + args.join(' ') + ': ' + (String(stderr || '').trim() || err.message));
            e.absent = /No such file or directory|does not exist/.test(String(stderr));
            reject(e);
        });
    });
}

/* A chain's rules with handles: [{ line, handle, iif, mine }]; null without
 * the chain. */
function rules(nft, chain) {
    return nft(['-a', 'list', 'chain'].concat(chain)).then(function (out) {
        return out.split('\n').map(function (line) {
            var h = /# handle (\d+)\s*$/.exec(line);
            if (!h || /^\s*(chain|table)\b/.test(line)) return null;
            var i = /iifname "([^"]+)"/.exec(line);
            return { line: line, handle: h[1], iif: i ? i[1] : null, mine: line.indexOf('comment "' + COMMENT + '"') >= 0 };
        }).filter(Boolean);
    }, function (err) {
        if (err.absent) return null;
        throw err;
    });
}

function rule(iif) {
    return ['iifname', '"' + iif + '"', 'tcp', 'dport', '{ ' + SSH_PORT + ', ' + RELAY_PORT + ' }', 'accept', 'comment', '"' + COMMENT + '"'];
}

function seq(items, fn) {
    return items.reduce(function (p, x) { return p.then(function () { return fn(x); }); }, Promise.resolve());
}

/* Our rules in chain for exactly the interfaces ifs: the missing ones
 * inserted at the top, those for other interfaces removed. Resolves the
 * interfaces added, or null without the chain. */
function keep(nft, chain, ifs) {
    return rules(nft, chain).then(function (rs) {
        if (rs === null) return null;
        var mine = rs.filter(function (r) { return r.mine; });
        var stale = mine.filter(function (r) { return ifs.indexOf(r.iif) < 0; });
        var add = ifs.filter(function (i) { return !mine.some(function (r) { return r.iif === i; }); });
        return seq(stale, function (r) {
            return nft(['delete', 'rule'].concat(chain, ['handle', r.handle]));
        }).then(function () {
            return seq(add, function (i) { return nft(['insert', 'rule'].concat(chain, rule(i))); });
        }).then(function () { return add; });
    });
}

/* The interfaces mgu-uplink guards; [] without its table. */
function guarded(nft) {
    return rules(nft, UPLINK).then(function (rs) {
        var out = [];
        (rs || []).forEach(function (r) {
            if (r.iif && !r.mine && out.indexOf(r.iif) < 0) out.push(r.iif);
        });
        return out;
    });
}

/* One check: resolves the interfaces open now. */
function ensure(nft) {
    nft = nft || execNft;
    return guarded(nft).then(function (ifs) {
        return keep(nft, UPLINK, ifs).then(function () {
            return keep(nft, UNIT, ifs);
        }).then(function () { return ifs; });
    });
}

/* Removes every rule of ours from both chains. */
function close(nft) {
    nft = nft || execNft;
    return seq([UPLINK, UNIT], function (chain) { return keep(nft, chain, []); });
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return null;
    }
}

/* A file written whole by rename. */
function writeFile(file, text, mode) {
    var tmp = file + '.tmp';
    fs.writeFileSync(tmp, text, { mode: mode });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
}

/* Where the uplink is: { interface, ip, network, kind } (null fields when
 * not known). */
function where() {
    var l = readJson(LEASE) || {};
    var s = readJson(UPLINK_STATUS) || {};
    var d = s.device || {};
    var w = s.wifi || {};
    var network = d.kind === 'wifi' ? (w.ssid || d.name || null) : (d.name || null);
    return { interface: l.interface || null, ip: l.ip || null, network: network, kind: d.kind || null };
}

/* Where the unit's sshd listens: '127.0.0.1' for a wildcard or loopback
 * listener (IPv4, or IPv6 ::), else its first IPv4 address; '127.0.0.1'
 * when none is found. */
function sshTarget(tcp, tcp6) {
    var port = ('000' + SSH_PORT.toString(16).toUpperCase()).slice(-4);
    var read = function (f) { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };
    var listen = function (text) {
        return text.split('\n').slice(1).map(function (l) { return l.trim().split(/\s+/); })
            .filter(function (c) { return c.length > 3 && c[3] === '0A' && c[1].split(':')[1] === port; })
            .map(function (c) { return c[1].split(':')[0]; });
    };
    var v4 = listen(tcp === undefined ? read(PROC_TCP) : tcp).map(function (hex) {
        var n = parseInt(hex, 16);
        return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join('.');
    });
    var v6 = listen(tcp6 === undefined ? read(PROC_TCP6) : tcp6);
    if (v4.indexOf('0.0.0.0') >= 0 || v4.indexOf('127.0.0.1') >= 0 || v6.some(function (h) { return /^0+$/.test(h); })) return '127.0.0.1';
    return v4[0] || '127.0.0.1';
}

/* The relay: each connection on port to the unit's sshd. */
function relay(port, log, target) {
    target = target || sshTarget;
    var server = net.createServer(function (a) {
        var to = target();
        var b = net.connect(SSH_PORT, to);
        var done = function () { a.destroy(); b.destroy(); };
        a.on('error', done); b.on('error', done);
        a.on('close', done); b.on('close', done);
        a.pipe(b); b.pipe(a);
    });
    server.on('error', function (err) { log('relay: ' + err.message); });
    server.listen(port, '0.0.0.0', function () { log('relay on port ' + server.address().port + ' to the unit\'s sshd'); });
    return server;
}

/* DIR for the app: root:GROUP 2770 (without GROUP, or when it cannot be
 * given: 0777). */
function prepareDir(log) {
    try { fs.mkdirSync(DIR); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!fs.lstatSync(DIR).isDirectory()) throw new Error(DIR + ' is not a folder');
    try {
        if (!GROUP) throw new Error('no group');
        var line = fs.readFileSync('/etc/group', 'utf8').split('\n')
            .filter(function (l) { return l.split(':')[0] === GROUP; })[0];
        if (!line) throw new Error('no group ' + GROUP);
        fs.chownSync(DIR, 0, Number(line.split(':')[2]));
        fs.chmodSync(DIR, parseInt('2770', 8));
    } catch (e) {
        if (GROUP) log(DIR + ': ' + e.message + ': open to all');
        fs.chmodSync(DIR, parseInt('777', 8));
    }
}

/* The switch as saved: true unless STATE says off. */
function savedOn() {
    var s = readJson(STATE);
    return !(s && s.on === false);
}

/* The app's request, taken: true (on), false (off) or null (none). */
function takeRequest() {
    var file = path.join(DIR, 'request');
    var text;
    try {
        text = fs.readFileSync(file, 'utf8').trim();
    } catch (e) {
        return null;
    }
    try { fs.unlinkSync(file); } catch (e) { /* gone already */ }
    return text === 'on' ? true : text === 'off' ? false : null;
}

/* run: the switch, the check every CHECK_MS and the relay while on, until
 * SIGTERM. */
function run(nft, log, signals) {
    nft = nft || execNft;
    signals = signals || process;
    log = log || function (line) { console.log('wifi-ssh: ' + line); };
    prepareDir(log);
    var on = savedOn();
    log('switched ' + (on ? 'on' : 'off') + ' at start');
    var server = null, closed = false;
    var chain = Promise.resolve(), last = null, timers = [], stopping = false, queued = false;
    function status(open, error) {
        var w = where();
        var s = { on: on, open: open, interface: w.interface, ip: w.ip, network: w.network, kind: w.kind,
            ports: [SSH_PORT, RELAY_PORT], updated: Date.now(), error: error || null };
        try {
            writeFile(path.join(DIR, 'status.json'), JSON.stringify(s) + '\n', parseInt('644', 8));
        } catch (e) {
            if (e.message !== last) log(DIR + ': ' + e.message);
        }
        return s;
    }
    function check() {
        if (queued) return chain;
        queued = true;
        chain = chain.then(function () {
            queued = false;
            if (stopping) return null;
            var asked = takeRequest();
            if (asked !== null && asked !== on) {
                on = asked;
                log('switched ' + (on ? 'on' : 'off') + ' by the app');
                try {
                    writeFile(STATE, JSON.stringify({ on: on }) + '\n', parseInt('644', 8));
                } catch (e) {
                    log(STATE + ': ' + e.message);
                }
            }
            if (!on) {
                if (server) { server.close(); server = null; }
                if (closed) return [];
                return close(nft).then(function () { closed = true; return []; });
            }
            closed = false;
            if (!server) server = relay(RELAY_PORT, log);
            return ensure(nft);
        }).then(function (ifs) {
            if (ifs === null) return;
            var s = status(ifs);
            var now = !on ? 'off' : ifs.length ? 'open on ' + ifs.join(', ') + (s.ip ? ' (' + (s.network || s.interface) + '): ssh root@' + s.ip +
                ', or -p ' + RELAY_PORT : '') : 'on, nothing to open: no interface mgu-uplink guards';
            if (now !== last) log(now);
            last = now;
        }, function (err) {
            status([], err.message);
            if (err.message !== last) log(err.message);
            last = err.message;
        });
        return chain;
    }
    return new Promise(function (resolve) {
        var stop = function () {
            if (stopping) return;
            stopping = true;
            timers.forEach(clearInterval);
            if (server) server.close();
            chain.then(function () { return close(nft); }).then(function () { log('closed'); },
                function (err) { log(err.message); }).then(resolve);
        };
        signals.on('SIGTERM', stop);
        signals.on('SIGINT', stop);
        timers.push(setInterval(check, CHECK_MS));
        timers.push(setInterval(function () {
            if (fs.existsSync(path.join(DIR, 'request'))) check();
        }, REQUEST_MS));
        check();
    });
}

if (require.main === module) {
    var what = process.argv[2];
    if (what === 'run') {
        run().then(function () { process.exit(0); });
    } else if (what === 'close') {
        close().then(function () { process.exit(0); }, function (err) { console.error('wifi-ssh: ' + err.message); process.exit(1); });
    } else {
        console.error('usage: wifi_ssh.js run|close');
        process.exit(2);
    }
}

module.exports = { ensure: ensure, close: close, keep: keep, guarded: guarded, sshTarget: sshTarget, relay: relay, run: run,
    where: where, COMMENT: COMMENT, RELAY_PORT: RELAY_PORT };
