// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* App startup's screens from the service's status.json: render(d) -> {status, rows: [{text, enabled, act}]},
 * press(i, d) -> {request} | null; d = {status}. Pure: no files, no RHMI. Node 8. */
const ROWS = 12;
const ASK_MS = 5000;
/* Apps whose work is in the background: switching their automatic start off needs a second press. */
const BACKGROUND = ['robertn_waze_cluster', 'cluster_themes', 'ambient_config', 'warmup'];
const SAYS = { autostart: 'starts by itself', manually: 'starts when opened', lum: 'lum (not switchable)' };
const SHORT = { autostart: 'by itself', manually: 'when opened', lum: 'lum' };

function clip(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function memOf(a) { return a.rssMb + a.swapMb; }

class Screens {
    constructor(o) {
        o = o || {};
        this.now = o.now || (() => Date.now());
        this.newId = o.newId || (() => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
        this.stack = [{ kind: 'home', page: 0 }];
        this.armed = null;
        this.asked = null;
        this.result = null;
    }
    top() { return this.stack[this.stack.length - 1]; }
    push(s) { s.page = 0; this.stack.push(s); this.armed = null; this.result = null; }
    back() { if (this.stack.length > 1) this.stack.pop(); this.armed = null; this.result = null; }
    ask(action, args) {
        const id = this.newId();
        this.asked = { id, at: this.now() };
        this.result = null;
        return { request: { id, action, args } };
    }
    /* The answer to what was asked: kept for the status line; busy until it comes, at most ASK_MS. */
    settle(s) {
        if (!this.asked) return false;
        if (s.last && s.last.id === this.asked.id) { this.result = s.last; this.asked = null; return false; }
        if (this.now() - this.asked.at > ASK_MS) { this.result = { ok: false, message: 'the service did not answer' }; this.asked = null; return false; }
        return true;
    }
    line(idle) {
        if (this.asked) return 'Asked the service…';
        if (this.result) return (this.result.ok ? 'Done: ' : 'FAILED: ') + this.result.message;
        return idle;
    }
    paged(scr, header, items) {
        const room = ROWS - header.length;
        const paging = items.length > room;
        const per = Math.max(1, paging ? room - 2 : room);
        const pages = Math.max(1, Math.ceil(items.length / per));
        if (scr.page >= pages) scr.page = pages - 1;
        const shown = items.slice(scr.page * per, scr.page * per + per);
        const nav = paging ? [
            { text: 'Previous page (' + (scr.page + 1) + '/' + pages + ')', enabled: scr.page > 0, act: () => { scr.page--; } },
            { text: 'Next page', enabled: scr.page < pages - 1, act: () => { scr.page++; } }] : [];
        return header.concat(shown, nav);
    }
    render(d) {
        const s = d.status;
        if (!s) return { status: 'The App startup service is not running: install App startup from the Store, then restart the head unit', rows: [] };
        const busy = this.settle(s);
        const top = this.top();
        const back = { text: '← Back', enabled: true, act: () => this.back() };
        const m = s.memory;
        if (top.kind === 'home') {
            const memRow = { text: m ? 'Memory for apps: ' + m.limitMb + ' MB ' + (m.savedMb ? '(kept at every start)' : m.limitMb === m.bmwMb ? '(BMW default)' : '(until the next start)')
                : 'Memory for apps: not available', enabled: !!m, act: () => this.push({ kind: 'memory' }) };
            const items = (s.apps || []).map((a) => {
                const what = a.next !== a.now ? SAYS[a.now] + ' → ' + SHORT[a.next] + ', from the next start' : SAYS[a.now];
                return { text: clip(a.id + ' – ' + what + (memOf(a) ? ' · ' + memOf(a) + ' MB' : ''), 80), enabled: true,
                    act: () => this.push({ kind: 'app', id: a.id }) };
            });
            const idle = !s.customApps.ok ? s.customApps.error
                : m ? 'Apps use ' + m.usageMb + '/' + m.limitMb + ' MB, ' + m.swapMb + ' MB in swap' : 'Apps: ' + items.length;
            return { status: this.line(idle), rows: this.paged(top, [memRow], items) };
        }
        if (top.kind === 'app') {
            const a = (s.apps || []).filter((x) => x.id === top.id)[0];
            if (!a) return { status: 'Not listed any more', rows: [back] };
            const on = a.next === 'autostart';
            const warn = on && BACKGROUND.indexOf(a.id) >= 0;
            const armed = this.armed === a.id;
            const row = a.now === 'lum'
                ? { text: 'Starts on its own terms (lum): not switchable', enabled: false, act: null }
                : { text: armed ? 'Press again to turn OFF: what it does in the background stops until you open it' : 'Start by itself: turn ' + (on ? 'OFF' : 'ON'),
                    enabled: !busy, act: () => {
                        if (warn && !armed) { this.armed = a.id; return null; }
                        this.armed = null;
                        return this.ask('autostart', { app: a.id, on: !on });
                    } };
            const idle = a.id + (a.version ? ' ' + a.version : '') + ': ' + SAYS[a.now] + ' now' +
                (a.next !== a.now ? ', ' + SHORT[a.next] + ' from the next start' : '') + (memOf(a) ? ' · ' + memOf(a) + ' MB' : '');
            return { status: this.line(idle), rows: [back, row] };
        }
        if (!m) return { status: 'Memory for apps: not available', rows: [back] };
        if (top.kind === 'memory') {
            const rows = [back].concat(m.choices.filter((c) => c.mb !== m.bmwMb).map((c) => ({
                text: c.mb + ' MB' + (c.why ? ' – ' + c.why : ''), enabled: !c.why && !busy, act: () => this.push({ kind: 'choice', mb: c.mb }) })));
            rows.push({ text: 'BMW default (' + m.bmwMb + ' MB)', enabled: !busy, act: () => this.ask('memory_default', {}) });
            const idle = 'Limit ' + m.limitMb + ' MB, used ' + m.usageMb + ', peak ' + m.maxMb + ', full ' + m.failcnt + '×, swap ' + m.swapMb +
                ' MB, ' + m.availMb + ' MB free' + (m.savedMb ? ', kept ' + m.savedMb + ' MB' : '');
            return { status: this.line(idle), rows };
        }
        if (top.kind === 'choice') {
            const go = (keep) => () => { const r = this.ask('memory', { mb: top.mb, keep }); this.stack.pop(); return r; };
            return { status: this.line('Memory for apps: ' + top.mb + ' MB'), rows: [back,
                { text: top.mb + ' MB for now (until the next start)', enabled: !busy, act: go(false) },
                { text: top.mb + ' MB at every start', enabled: !busy, act: go(true) }] };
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
module.exports = { Screens, ROWS, BACKGROUND };
