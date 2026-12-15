// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * map_size_hold.js - this app's request for the phone's cluster map size,
 * held on waze-on-cluster's patch daemon (patchd) for as long as the app's
 * setting is on.
 *
 * patchd's socket (PATCH_PATH; newline-delimited JSON; group tm_oap_app)
 * takes {"cmd":"map-size","w","h","safe":"WxH+X+Y","owner"}: the size the
 * phone draws the cluster map at, and its safe area (where the phone keeps
 * its cards), for as long as the connection that asked is open
 * (native/waze-on-cluster/patch/patchd.js "map-size", patch/map_size.js).
 * {"cmd":"map-size","w":null}, or the connection closing, gives it back;
 * the newest open request is in effect, the default 1088x480 with none.
 * patchd answers each with {"ev":"map-size-reply","ok","map_size",
 * "in_effect"} or {"ok":false,"reason"}, once the size is written.
 *
 * A change of the size or the safe area ends the phone's session (it
 * connects again with the new one), so the request is never given back for
 * a moment: hold() keeps a connection open and asks on each new one
 * (connected again after a close or an error, BACKOFF_MS apart); release()
 * gives it back and closes. A patchd without the command (a waze-on-cluster
 * before it) says nothing, or "refused" while it is busy: after REPLY_MS
 * without an answer it is taken as one, logged once, and the connection
 * kept open (a newer patchd started in its place closes it, and is asked
 * again). A request patchd turns away (ok false) is logged once.
 *
 * Node 8.
 */
'use strict';

const net = require('net');
const EventEmitter = require('events');

const PATCH_PATH = '/dev/shm/waze-on-cluster/patch.sock';
const BACKOFF_MS = [1000, 2000, 5000, 10000, 30000];
const REPLY_MS = 15000;       /* no map-size-reply by then: a patchd without the command */
const STEADY_MS = 30000;      /* a connection open this long starts the back-off over */
const MAX_LINE = 1 << 20;     /* a longer line from patchd: the connection dropped */

class MapSizeHold extends EventEmitter {
    /* opts: log ({info, warn}), request ({ w, h, safe, owner }: the map-size
     * command's fields); for tests: path, connect (net.connect's shape),
     * now, setTimeout/clearTimeout. Emits 'change' when status() changes. */
    constructor(opts) {
        super();
        this.log = opts.log;
        this.request = opts.request;
        this.path = opts.path || PATCH_PATH;
        this.connect = opts.connect || ((p) => net.connect(p));
        this.now = opts.now || Date.now;
        this.setTimeout = opts.setTimeout || setTimeout;
        this.clearTimeout = opts.clearTimeout || clearTimeout;
        this.want = false;
        this.sock = null;
        this.up = false;
        this.openedAt = 0;
        this.backoff = 0;
        this.retryTimer = null;
        this.replyTimer = null;
        this.state = 'off';       /* off, connecting, asked, held, waiting, unsupported, refused */
        this.reason = '';         /* why: patchd's reason, the socket's error, the owner on top */
        this.logged = {};         /* what was logged once */
    }

    /* The request held from now on, while release() is not called. */
    hold() {
        if (this.want) return;
        this.want = true;
        this.backoff = 0;
        this.log.info(`map size: asking patchd for ${this._text()}`);
        this._open();
    }

    /* Given back: told to patchd, and the connection closed. */
    release() {
        if (!this.want) return;
        this.want = false;
        this._stopTimers();
        if (this.sock) {
            if (this.up) this._write({ cmd: 'map-size', w: null });
            this._drop(true);
            this.log.info('map size: given back');
        }
        this._set('off', '');
    }

    /* The connection closed without a word (the app stopping): patchd gives
     * the request back with it. */
    close() {
        this.want = false;
        this._stopTimers();
        this._drop();
        this._set('off', '');
    }

    status() {
        return { state: this.state, reason: this.reason };
    }

    _text() {
        const r = this.request;
        return `${r.w}x${r.h}` + (r.safe ? ` (safe ${r.safe})` : '');
    }

    _set(state, reason) {
        if (state === this.state && reason === this.reason) return;
        this.state = state;
        this.reason = reason;
        this.emit('change');
    }

    _once(key, line) {
        if (this.logged[key]) return;
        this.logged[key] = true;
        this.log.warn(line);
    }

    _stopTimers() {
        this.clearTimeout(this.retryTimer);
        this.clearTimeout(this.replyTimer);
        this.retryTimer = this.replyTimer = null;
    }

    /* The connection let go: ended after what was written (graceful), or
     * at once. Its late events are ignored (this.sock is another). */
    _drop(graceful) {
        const s = this.sock;
        this.sock = null;
        this.up = false;
        if (!s) return;
        try {
            if (graceful) s.end();
            else s.destroy();
        } catch (e) {
            /* gone already */
        }
    }

    _write(obj) {
        try {
            this.sock.write(JSON.stringify(obj) + '\n');
        } catch (e) {
            /* the close that follows says it */
        }
    }

    _open() {
        if (!this.want || this.sock) return;
        let sock;
        try {
            sock = this.connect(this.path);
        } catch (e) {
            this._closed(null, e && (e.code || e.message));
            return;
        }
        this.sock = sock;
        this.up = false;
        let buf = '', error = '';
        this._set('connecting', '');
        if (sock.setEncoding) sock.setEncoding('utf8');
        sock.on('connect', () => {
            if (this.sock !== sock) return;
            this.up = true;
            this.openedAt = this.now();
            this._write(Object.assign({ cmd: 'map-size' }, this.request));
            this._set('asked', '');
            this.clearTimeout(this.replyTimer);
            this.replyTimer = this.setTimeout(() => {
                this.replyTimer = null;
                if (this.sock !== sock || this.state !== 'asked') return;
                this._once('unsupported', `map size: no answer from patchd in ${REPLY_MS / 1000} s: ` +
                    'a waze-on-cluster without the map size at runtime; going on without it');
                this._set('unsupported', 'no answer');
            }, REPLY_MS);
        });
        sock.on('data', (d) => {
            if (this.sock !== sock) return;
            buf += d;
            if (buf.length > MAX_LINE) {
                this._drop();
                this._closed(sock, 'a line too long');
                return;
            }
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl).trim();
                buf = buf.slice(nl + 1);
                if (!line) continue;
                let msg = null;
                try { msg = JSON.parse(line); } catch (e) { msg = null; }
                if (msg && typeof msg === 'object') this._message(msg);
                if (this.sock !== sock) return;
            }
        });
        sock.on('error', (e) => { error = (e && (e.code || e.message)) || 'error'; });
        sock.on('close', () => {
            if (this.sock !== sock) return;
            this.sock = null;
            this.up = false;
            this._closed(sock, error || 'closed');
        });
    }

    /* The connection gone (sock null: none made): asked again later. */
    _closed(sock, why) {
        this.clearTimeout(this.replyTimer);
        this.replyTimer = null;
        if (!this.want) return;
        if (this.openedAt && this.now() - this.openedAt >= STEADY_MS) this.backoff = 0;
        this.openedAt = 0;
        const ms = BACKOFF_MS[Math.min(this.backoff, BACKOFF_MS.length - 1)];
        this.backoff++;
        if (this.state !== 'connecting' || this.backoff === 1) this.log.info(`map size: patchd ${why}; asking again in ${ms / 1000} s`);
        this._set('connecting', why);
        this.clearTimeout(this.retryTimer);
        this.retryTimer = this.setTimeout(() => {
            this.retryTimer = null;
            this._open();
        }, ms);
    }

    _message(msg) {
        if (msg.ev === 'map-size-reply') {
            this.clearTimeout(this.replyTimer);
            this.replyTimer = null;
            if (!msg.ok) {
                const why = String(msg.reason || 'refused');
                this._once('reply:' + why, `map size: patchd turned the request away: ${why}; going on without it`);
                this._set('refused', why);
                return;
            }
            this.backoff = 0;
            this._inEffect(msg.in_effect !== false, msg.map_size);
        } else if (msg.ev === 'refused' && msg.cmd === 'map-size') {
            /* only a patchd without the command refuses it this way (while busy) */
            this.clearTimeout(this.replyTimer);
            this.replyTimer = null;
            this._once('unsupported', `map size: patchd refused it (${msg.reason || ''}): ` +
                'a waze-on-cluster without the map size at runtime; going on without it');
            this._set('unsupported', String(msg.reason || ''));
        } else if (msg.ev === 'status' && msg.map_size && typeof msg.map_size === 'object' &&
            (this.state === 'held' || this.state === 'waiting')) {
            /* another app's newer request on top of this one, or gone again */
            this._inEffect(msg.map_size.owner === this.request.owner, msg.map_size);
        }
    }

    _inEffect(mine, size) {
        const state = mine ? 'held' : 'waiting';
        const owner = size && size.owner ? String(size.owner) : '';
        const reason = mine ? '' : owner;
        if (state !== this.state || reason !== this.reason) {
            this.log.info(mine ? `map size: ${this._text()} in effect` :
                `map size: asked, under ${owner || 'another request'}'s (${size && size.size})`);
        }
        this._set(state, reason);
    }
}

module.exports = { MapSizeHold, PATCH_PATH, BACKOFF_MS, REPLY_MS, STEADY_MS };
