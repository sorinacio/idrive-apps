// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * model.js - what App startup shows and asks the app-startup service, from the service's status.json. No drawing
 * and no files: views.js draws view(), main.js writes the requests. Node 8.
 *
 *   const m = new Model({ now, newId });
 *   m.view(status)              what the page shows
 *   m.toggle(id, status)        an app's automatic start switched: { request } | null
 *   m.confirmOff(), m.cancel()  the card a background app gets before it is switched off
 *   m.pick(mb)                  a memory limit picked
 *   m.memory(keep, status)      the picked limit, for now (keep false) or at every start: { request } | null
 *   m.memoryDefault(status)     the BMW default: { request } | null
 *   m.setTab(name)              'apps' or 'memory'
 *
 * One request at a time: until its answer (status.last.id) or ASK_MS, every action returns null.
 */
const ASK_MS = 5000;
const STALE_MS = 30000;     // the service writes its status every 5 s: one this old means it stopped
/* Apps whose work is in the background: switching their automatic start off asks first. */
const BACKGROUND = ['robertn_waze_cluster', 'cluster_themes', 'ambient_config', 'warmup'];
const TABS = ['apps', 'memory'];

class Model {
    constructor(o) {
        o = o || {};
        this.now = o.now || (() => Date.now());
        this.newId = o.newId || (() => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
        this.tab = 'apps';
        this.card = null;       // { kind: 'background', id }
        this.chosen = null;     // the memory limit picked (MB); null: the current one
        this.asked = null;      // { id, at }
        this.result = null;     // { ok, message }
    }
    ask(action, args) {
        const id = this.newId();
        this.asked = { id, at: this.now() };
        this.result = null;
        return { request: { id, action, args } };
    }
    /** The answer to what was asked, when it came; true while it is awaited. */
    settle(s) {
        if (!this.asked) return false;
        if (s && s.last && s.last.id === this.asked.id) {
            this.result = { ok: !!s.last.ok, message: String(s.last.message || '') };
            this.asked = null;
            return false;
        }
        if (this.now() - this.asked.at > ASK_MS) {
            this.result = { ok: false, message: 'the service did not answer' };
            this.asked = null;
            return false;
        }
        return true;
    }
    setTab(name) {
        if (TABS.indexOf(name) < 0) return;
        this.tab = name;
        this.card = null;
    }
    toggle(id, s) {
        const a = s && (s.apps || []).filter((x) => x.id === id)[0];
        if (!a || a.now === 'lum' || this.settle(s)) return null;
        const on = a.next === 'autostart';
        if (on && BACKGROUND.indexOf(id) >= 0) {
            this.card = { kind: 'background', id };
            return null;
        }
        return this.ask('autostart', { app: id, on: !on });
    }
    confirmOff() {
        const c = this.card;
        if (!c || c.kind !== 'background' || this.asked) return null;
        this.card = null;
        return this.ask('autostart', { app: c.id, on: false });
    }
    cancel() { this.card = null; }
    pick(mb) { this.chosen = mb; }
    /** The picked choice of status.memory.choices: { mb, why }, or null without a memory group. */
    choice(s) {
        const m = s && s.memory;
        if (!m) return null;
        const mb = this.chosen === null ? m.limitMb : this.chosen;
        return (m.choices || []).filter((c) => c.mb === mb)[0] || { mb, why: 'not one of the choices' };
    }
    memory(keep, s) {
        const c = this.choice(s);
        if (!c || c.why || this.settle(s)) return null;
        return this.ask('memory', { mb: c.mb, keep: !!keep });
    }
    memoryDefault(s) {
        if (!s || !s.memory || this.settle(s)) return null;
        return this.ask('memory_default', {});
    }
    view(s) {
        const busy = this.settle(s);
        const line = this.asked ? { text: 'Asked the service…', kind: 'busy' }
            : this.result ? { text: (this.result.ok ? 'Done: ' : 'Failed: ') + this.result.message, kind: this.result.ok ? 'ok' : 'fail' }
                : null;
        const stale = !!s && typeof s.updated === 'number' && this.now() - s.updated > STALE_MS;
        if (!s || stale) return { service: false, stale, tab: this.tab, busy, line };
        const list = s.apps || [];
        const m = s.memory || null, c = this.choice(s);
        return {
            service: true, tab: this.tab, busy, line, card: this.card,
            error: s.customApps && !s.customApps.ok ? String(s.customApps.error || 'custom_apps.json can not be read') : null,
            apps: list.map((a) => ({
                id: a.id, version: a.version || '', rssMb: a.rssMb || 0, swapMb: a.swapMb || 0, running: !!a.running,
                on: a.next === 'autostart', lum: a.now === 'lum',
                pill: a.now === 'lum' ? 'LUM' : a.next !== a.now ? (a.next === 'autostart' ? 'ON AT NEXT START' : 'OFF AT NEXT START') : null,
            })),
            autostart: list.filter((a) => a.now === 'autostart').length,
            changes: list.filter((a) => a.next !== a.now).length,
            memory: m && {
                limitMb: m.limitMb, usageMb: m.usageMb, maxMb: m.maxMb, failcnt: m.failcnt, swapMb: m.swapMb, availMb: m.availMb,
                savedMb: m.savedMb, bmwMb: m.bmwMb, choices: m.choices || [], chosen: c.mb, why: c.why,
            },
        };
    }
}

module.exports = { Model, TABS, BACKGROUND };
