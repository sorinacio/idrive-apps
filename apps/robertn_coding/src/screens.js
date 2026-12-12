// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The Coding app's screens from the coding service's files: render(data) -> {status, rows: [{text, enabled, act}]},
 * press(i, data) -> {request} | null. Pure: no files, no RHMI (jsonCache gets its fs from the app). Node 8. */
const ROWS = 12;
const ASK_MS = 5000;
const STATE_LABEL = { unknown: 'Not supported', read_only: 'Read only', ready: 'Ready', invalid: 'INVALID – restore it',
    confirmed: 'Coded', refused: 'Refuses coding' };
const WRITABLE = ['ready', 'confirmed', 'invalid', 'refused'];

function hx2(n) { return ('0' + n.toString(16).toUpperCase()).slice(-2); }
function title(m) { return (m.name || 'Module') + ' (0x' + hx2(m.addr) + ')'; }
function clip(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function label(opts, hex) { const o = (opts || []).filter((x) => x.hex === hex)[0]; return o && o.label ? o.label : hex; }
function keyOf(c) { return [c.did, c.start, c.end, c.mask].join(':'); }
function when(iso) { return String(iso || '').slice(0, 16).replace('T', ' '); }
function fieldName(f) {
    return f.name || ('byte ' + f.start + (f.end !== f.start ? '-' + f.end : '') + ' mask ' + ('00000000' + f.mask.toString(2)).slice(-8));
}
function featureName(f) { return f.title + (f.tested === false ? ' (untested)' : ''); }
/* Text in lines of at most n characters, broken between words. */
function wrap(s, n) {
    const lines = [];
    let cur = '';
    String(s).split(/\s+/).filter(Boolean).forEach((w) => {
        while (w.length > n) { if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, n)); w = w.slice(n); }
        if (!w) return;
        if (!cur) cur = w;
        else if (cur.length + 1 + w.length <= n) cur += ' ' + w;
        else { lines.push(cur); cur = w; }
    });
    if (cur) lines.push(cur);
    return lines;
}
/* Rows into pages of `per` rows. In a list with section headers (rows with head: true) a page never ends on a header, and
 * a page that goes on with a section starts with its header again. */
function split(items, per) {
    const sections = per >= 2 && items.some((r) => r.head);
    const pages = [];
    let cur = [], head = null;
    items.forEach((r) => {
        if (sections && r.head) {
            head = r;
            if (cur.length >= per - 1) { pages.push(cur); cur = []; }
        } else if (cur.length >= per) {
            pages.push(cur);
            cur = sections && head ? [head] : [];
        }
        cur.push(r);
    });
    if (cur.length || !pages.length) pages.push(cur);
    return pages;
}

/* A reader of JSON files that parses a file again only when it changed: its inode (the service writes by rename), size
 * or mtime. The BDC's state file is 1.7 MB and the app polls twice a second. `io` is fs (statSync, readFileSync); a
 * file that cannot be read or parsed reads as null. */
function jsonCache(io) {
    const cache = {};
    return function read(file) {
        let s;
        try { s = io.statSync(file); } catch (e) { delete cache[file]; return null; }
        const stamp = [s.ino, s.size, s.mtimeMs !== undefined ? s.mtimeMs : +s.mtime].join(':');
        const hit = cache[file];
        if (hit && hit.stamp === stamp) return hit.value;
        let value = null;
        try { value = JSON.parse(io.readFileSync(file, 'utf8')); } catch (e) { value = null; }
        cache[file] = { stamp, value };
        return value;
    };
}

class Screens {
    constructor(o) {
        o = o || {};
        this.now = o.now || (() => Date.now());
        this.newId = o.newId || (() => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
        this.stack = [{ kind: 'home', page: 0 }];
        this.pending = {};
        this.armed = null;
        this.asked = null;
        this.inflight = null;
        this.vin = null;
    }
    top() { return this.stack[this.stack.length - 1]; }
    push(s) { s.page = 0; this.stack.push(s); this.armed = null; }
    back() { if (this.stack.length > 1) this.stack.pop(); this.armed = null; }

    ask(action, args) {
        const id = this.newId();
        this.asked = { id, at: this.now() };
        if (action === 'code') this.inflight = { id, addr: args.addr };
        return { request: { id, action, args } };
    }
    busy(d) {
        const s = d.status;
        if (this.asked && (this.now() - this.asked.at > ASK_MS ||
            (s && ((s.job && s.job.id === this.asked.id) || (s.last && s.last.id === this.asked.id))))) this.asked = null;
        return !!(s && s.busy) || !!this.asked;
    }
    pendingFor(addr, c) { return (this.pending[addr] || []).filter((p) => p.key === keyOf(c))[0] || null; }
    setPending(addr, c, hex, name, current, options) {
        const list = (this.pending[addr] || []).filter((p) => p.key !== keyOf(c));
        if (hex !== current) {
            list.push({ key: keyOf(c), did: c.did, start: c.start, end: c.end, mask: c.mask, hex, title: name,
                from: label(options, current), to: label(options, hex) });
        }
        if (list.length) this.pending[addr] = list; else delete this.pending[addr];
    }

    paged(scr, header, items, footer) {
        const room = ROWS - header.length - footer.length;
        const paging = items.length > room;
        const per = Math.max(1, paging ? room - 2 : room);
        const all = split(items, per);
        const pages = all.length;
        if (scr.page >= pages) scr.page = pages - 1;
        const shown = all[scr.page];
        const nav = paging ? [
            { text: 'Previous page (' + (scr.page + 1) + '/' + pages + ')', enabled: scr.page > 0, act: () => { scr.page--; } },
            { text: 'Next page', enabled: scr.page < pages - 1, act: () => { scr.page++; } }] : [];
        return header.concat(shown, nav, footer);
    }
    statusLine(d, idle) {
        const s = d.status;
        if (s && s.busy && s.job) return 'Working: ' + s.job.action + ' – ' + clip(s.job.step || '', 70);
        if (this.asked) return 'Asked the service…';
        return idle;
    }
    confirmRow(key, critical, text, onGo) {
        const armed = this.armed === key;
        return { text: armed ? 'CRITICAL: car parked, ignition on – press again to ' + text : 'Car parked, ignition on – ' + text + (critical ? ' (critical)' : ''),
            enabled: true, act: () => {
                if (critical && !armed) { this.armed = key; return null; }
                this.armed = null;
                return onGo();
            } };
    }

    render(d) {
        if (!d.status) return { status: 'The Coding service is not running: install Coding from the Store, then restart the head unit', rows: [] };
        const car0 = d.car;
        const vin = car0 && car0.vin ? String(car0.vin) : '';
        if (vin && this.vin && vin !== this.vin) {
            this.pending = {}; this.inflight = null; this.armed = null; this.asked = null;
            this.stack = [{ kind: 'home', page: 0 }];
        }
        if (vin) this.vin = vin;
        const last = d.status.last;
        if (this.inflight && last && last.id === this.inflight.id && last.ok) {
            delete this.pending[this.inflight.addr];
            this.inflight = null;
        }
        const busy = this.busy(d);
        const top = this.top();
        const back = { text: '← Back', enabled: true, act: () => this.back() };
        const m = top.addr !== undefined && top.addr !== null ? d.module(top.addr) : null;
        if (top.kind === 'home') {
            const car = d.car, mods = car ? car.modules : [];
            const header = [{ text: car ? 'Scan modules again' : 'Scan modules (1–2 min)', enabled: !busy,
                act: () => { const r = this.ask('scan', { full: true }); this.push({ kind: 'progress', id: r.request.id }); return r; } }];
            const items = mods.map((x) => ({ text: clip(title(x) + ' – ' + (STATE_LABEL[x.state] || x.state), 70), enabled: true,
                act: () => this.push({ kind: 'module', addr: x.addr }) }));
            const footer = [{ text: 'Backups', enabled: true, act: () => this.push({ kind: 'backups', addr: null }) },
                { text: 'Restore all to baseline', enabled: !busy && mods.length > 0, act: () => this.push({ kind: 'confirm_restore_all' }) }];
            const boot = d.status.boot;   /* the service's check of the head unit after its reboot, while it is not ok */
            const idle = boot && !boot.ok && boot.message ? String(boot.message)
                : car ? 'VIN …' + String(car.vin || '').slice(-7) + ' – ' + mods.length + ' modules' : 'No scan yet';
            return { status: this.statusLine(d, idle), rows: this.paged(top, header, items, footer) };
        }
        if (top.kind === 'progress') {
            const s = d.status;
            const mine = s.job && s.job.id === top.id;
            const done = s.last && s.last.id === top.id ? s.last : null;
            if (done && done.ok && done.action === 'code' && top.addr !== undefined) delete this.pending[top.addr];
            const lines = mine ? (s.job.lines || []).slice(-(ROWS - 1)) : [];
            const status = done ? (done.ok ? 'Done: ' : 'FAILED: ') + done.message : mine ? 'Working: ' + clip(s.job.step || '', 70) : 'Waiting for the service…';
            return { status, rows: [{ text: '← Back', enabled: !mine, act: () => {
                    if (done && done.ok && top.confirm && this.stack.length > 2) this.stack.pop();
                    this.back();
                } }]
                .concat(lines.map((l) => ({ text: clip(l, 80), enabled: true, act: null }))) };
        }
        if (!m && top.kind !== 'backups' && top.kind !== 'confirm_restore_all') {
            return { status: 'Module not found: scan again', rows: [back] };
        }
        if (top.kind === 'module') {
            const pend = this.pending[m.addr] || [];
            const can = !busy && WRITABLE.indexOf(m.state) >= 0;
            const restoreRow = { text: 'Backups / restore', enabled: true, act: () => this.push({ kind: 'backups', addr: m.addr }) };
            const rows = [back,
                { text: 'Features (' + (m.view ? m.view.features.length : 0) + ')', enabled: !!(m.view && m.view.features.length),
                    act: () => this.push({ kind: 'features', addr: m.addr }) },
                { text: 'Expert', enabled: !!m.view, act: () => this.push({ kind: 'expert', addr: m.addr }) },
                { text: 'Back up now', enabled: !busy && !!m.view,
                    act: () => { const r = this.ask('backup', { addr: m.addr }); this.push({ kind: 'progress', id: r.request.id }); return r; } }];
            if (m.state === 'invalid') rows.splice(1, 0, restoreRow);   /* an invalid module is restored first */
            else rows.push(restoreRow);
            if (pend.length) {
                rows.push({ text: 'Apply ' + pend.length + ' change' + (pend.length > 1 ? 's' : ''), enabled: can,
                    act: () => this.push({ kind: 'confirm_code', addr: m.addr }) });
                rows.push({ text: 'Discard changes', enabled: true, act: () => { delete this.pending[m.addr]; } });
            }
            const st = title(m) + ' – ' + (STATE_LABEL[m.state] || m.state) + (m.reason ? ': ' + m.reason : '') + (m.critical ? ' – critical module' : '');
            return { status: this.statusLine(d, clip(st, 110)), rows };
        }
        const changed = { status: 'This item changed: scan again or go back', rows: [back] };
        if (['features', 'expert', 'fields', 'options'].indexOf(top.kind) >= 0 && !m.view) return changed;
        if (top.kind === 'features') {
            const row = (f) => {
                const p = this.pendingFor(m.addr, f);
                return { text: clip(featureName(f) + ': ' + label(f.options, f.current) + (p ? ' → ' + p.to : ''), 80), enabled: true,
                    act: () => this.push({ kind: 'options', addr: m.addr, src: 'feature', id: f.id }) };
            };
            const feats = m.view.features, cats = [];
            feats.forEach((f) => { if (cats.indexOf(f.category || null) < 0) cats.push(f.category || null); });
            /* grouped by category in the order they first appear, each under a header row that cannot be pressed */
            const items = !cats.some((c) => c) ? feats.map(row) : cats.reduce((rows, c) => rows.concat(
                [{ text: clip('— ' + (c || 'Other') + ' —', 80), enabled: false, act: null, head: true }],
                feats.filter((f) => (f.category || null) === c).map(row)), []);
            return { status: this.statusLine(d, title(m) + ' – features'), rows: this.paged(top, [back], items, []) };
        }
        if (top.kind === 'expert') {
            const items = m.view.groups.map((g, gi) => ({ text: clip(g.did + ' ' + (g.group || '') + ' (' + g.fields.length + ')', 80).replace('  ', ' '),
                enabled: true, act: () => this.push({ kind: 'fields', addr: m.addr, g: gi }) }));
            return { status: this.statusLine(d, title(m) + ' – expert'), rows: this.paged(top, [back], items, []) };
        }
        if (top.kind === 'fields') {
            const g = m.view.groups[top.g];
            if (!g) return changed;
            const items = g.fields.map((f, fi) => {
                const c = { did: g.did, start: f.start, end: f.end, mask: f.mask };
                const p = this.pendingFor(m.addr, c);
                return { text: clip(fieldName(f) + ': ' + label(f.options, f.current) + (p ? ' → ' + p.to : ''), 80), enabled: f.options.length > 0,
                    act: () => this.push({ kind: 'options', addr: m.addr, src: 'field', g: top.g, f: fi }) };
            });
            return { status: this.statusLine(d, title(m) + ' – ' + g.did + ' ' + (g.group || '')), rows: this.paged(top, [back], items, []) };
        }
        if (top.kind === 'options') {
            let f, c, name;
            if (top.src === 'feature') {
                f = m.view.features.filter((x) => x.id === top.id)[0];
                if (!f) return changed;
                c = { did: f.did, start: f.start, end: f.end, mask: f.mask };
                name = featureName(f);
            } else {
                const g = m.view.groups[top.g];
                f = g && g.fields[top.f];
                if (!f) return changed;
                c = { did: g.did, start: f.start, end: f.end, mask: f.mask };
                name = fieldName(f);
            }
            const p = this.pendingFor(m.addr, c);
            const items = f.options.map((o) => ({ text: clip((o.label || o.hex) + (o.hex === f.current ? ' (current)' : '') + (p && p.hex === o.hex ? ' ← new' : ''), 80),
                enabled: true, act: () => { this.setPending(m.addr, c, o.hex, name, f.current, f.options); this.back(); } }));
            return { status: this.statusLine(d, clip(name, 110)), rows: this.paged(top, [back], items, []) };
        }
        if (top.kind === 'confirm_code') {
            const pend = this.pending[m.addr] || [];
            const items = [];
            pend.forEach((p) => {   /* each change, and under it the safety note of the coding on that field */
                items.push({ text: clip(p.title + ': ' + p.from + ' → ' + p.to, 80), enabled: true, act: null });
                const f = m.view ? m.view.features.filter((x) => keyOf(x) === p.key)[0] : null;
                if (f && f.safety) wrap('Safety: ' + f.safety, 80).forEach((line) => items.push({ text: line, enabled: true, act: null }));
            });
            const go = this.confirmRow('code:' + m.addr, m.critical, 'apply to ' + (m.name || 'the module'), () => {
                const r = this.ask('code', { addr: m.addr, changes: pend.map((p) => ({ did: p.did, start: p.start, end: p.end, mask: p.mask, hex: p.hex })),
                    critical_confirmed: !!m.critical });
                this.push({ kind: 'progress', id: r.request.id, addr: m.addr, confirm: true });
                return r;
            });
            go.enabled = !busy && pend.length > 0;
            return { status: this.statusLine(d, 'The module is written whole, then restarts (a few seconds).'), rows: this.paged(top, [back], items, [go]) };
        }
        if (top.kind === 'backups') {
            const list = d.backups.filter((b) => top.addr === null || b.addr === top.addr);
            const items = list.map((b) => ({ text: clip((b.kind === 'baseline' ? 'BASELINE' : b.kind) + ' ' + when(b.read_utc) + (top.addr === null ? ' ' + (b.name || hx2(b.addr)) : ''), 80),
                enabled: true, act: () => this.push({ kind: 'confirm_restore', addr: b.addr, file: b.file, read_utc: b.read_utc, bkind: b.kind }) }));
            return { status: this.statusLine(d, list.length + ' backup' + (list.length === 1 ? '' : 's')), rows: this.paged(top, [back], items, []) };
        }
        if (top.kind === 'confirm_restore') {
            const go = this.confirmRow('restore:' + top.file, m.critical, 'restore ' + (m.name || 'the module'), () => {
                const r = this.ask('restore', { addr: m.addr, file: top.file, critical_confirmed: !!m.critical });
                this.push({ kind: 'progress', id: r.request.id, confirm: true });
                return r;
            });
            go.enabled = !busy;
            return { status: this.statusLine(d, 'Restore ' + title(m) + ' to the ' + top.bkind + ' of ' + when(top.read_utc)), rows: [back, go] };
        }
        if (top.kind === 'confirm_restore_all') {
            const go = this.confirmRow('restore_all', true, 'restore every changed module', () => {
                const r = this.ask('restore_all', { critical_confirmed: true });
                this.push({ kind: 'progress', id: r.request.id, confirm: true });
                return r;
            });
            go.enabled = !busy;
            return { status: this.statusLine(d, 'Every module that differs from its baseline is restored to it.'), rows: [back, go] };
        }
        return { status: '', rows: [back] };
    }

    press(i, d) {
        const v = this.render(d);
        const row = v.rows[i];
        if (!row || !row.enabled || !row.act) return null;
        const r = row.act();
        return r && r.request ? r : null;
    }
}

module.exports = { Screens, ROWS, STATE_LABEL, jsonCache };
