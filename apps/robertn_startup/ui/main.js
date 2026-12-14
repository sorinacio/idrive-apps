// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * App startup on the MGU App Kit (kit/, MIT): the Store apps' automatic start and the apps' memory limit, through the
 * app-startup service (native/app-startup). It reads the service's /dev/shm/app-startup/status.json every second and
 * writes its request file; views.js draws the model (model.js) on page.js. The page is drawn when something
 * changed. Where the kit runs the screen, touch and the controller go through the kit. Elsewhere the HMI bar's
 * Previous, Next, Select and Next tab drive it. Node 8.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { Pages } = require('./page');
const { link } = require('./service');
const { Model, TABS } = require('./model');
const views = require('./views');

const RUN = '/dev/shm/app-startup';
const POLL_MS = 1000;
const FLASH_MS = 250;          // a pressed button lights up (G.button): drawn again after it
const NAV = ['BTN_PREV', 'BTN_NEXT', 'BTN_OK', 'BTN_TAB'];

mgu.run({
    async start(ctx) {
        const { ui, log } = ctx;
        const svc = link(RUN);
        const model = new Model();
        const pages = new Pages(G);
        let text, status = null, dirty = true, loop = null;
        const changed = () => { dirty = true; if (loop) loop.kick(); };
        const poll = () => {
            const r = svc.read();
            if (r.text !== text) { text = r.text; status = r.status; changed(); }
            else if (model.asked) changed();       // the wait for an answer runs out on the page too
        };
        const send = (r) => {
            if (r && r.request) log.info((svc.send(r.request) ? 'asked the service: ' : 'could not write the request: ') + r.request.action);
            changed();
            setTimeout(changed, FLASH_MS);
        };
        const act = {
            tab(i) { model.setTab(TABS[i] || TABS[0]); pages.reset(); changed(); },
            toggle(id) { send(model.toggle(id, status)); },
            confirmOff() { pages.reset(); send(model.confirmOff()); },
            cancel() { model.cancel(); pages.reset(); changed(); },
            pick(mb) { model.pick(mb); changed(); setTimeout(changed, FLASH_MS); },
            memory(keep) { send(model.memory(keep, status)); },
            memoryDefault() { send(model.memoryDefault(status)); },
        };
        async function render() {
            if (!dirty) return;
            dirty = false;
            const t = ctx.theme();
            const cv = ctx.canvas(1600, 520).clear(t.bg);
            const pg = pages.frame(cv, t);
            views.draw(pg, t, model.view(status), act);
            pages.done(pg);
            await ui.image('MAIN_GFX', cv);
        }
        ctx.onTab((i) => act.tab(i));
        ctx.onScroll((dy) => { const moved = pages.scroll(dy); if (moved) changed(); return moved; });
        ctx.onLayout(changed);
        NAV.forEach((id) => ctx.hideButton(id));
        ui.onClick('BTN_PREV', () => { if (pages.move(-1)) changed(); });
        ui.onClick('BTN_NEXT', () => { if (pages.move(1)) changed(); });
        ui.onClick('BTN_OK', () => { pages.press(); changed(); });
        ui.onClick('BTN_TAB', () => act.tab((TABS.indexOf(model.tab) + 1) % TABS.length));
        // back from Settings or a pop-up: drawn again, and once more when the renderer's surface is up
        ui.onVisible((name, on) => { if (name === 'MAIN' && on) { changed(); setTimeout(changed, 600); } });
        poll();
        setInterval(poll, POLL_MS);
        loop = ctx.loop('MAIN', 2, render);
        render().catch((e) => log.warn('first frame: ' + e));
    },
});
