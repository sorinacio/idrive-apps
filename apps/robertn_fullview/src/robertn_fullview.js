// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Map on whole cluster: the CarPlay or Android Auto map that Maps on
 * cluster shows in BMW's map window, over the whole instrument cluster
 * instead, with the speed over the left dial and the on-board computer's
 * pages on the right (fullview.js, bc_widget.js).
 *
 * One page: a box that turns it on or off (the app's own setting, kept in
 * its data folder, on once installed) and a line that says where the map
 * is or why it is still in BMW's window. The BC button on the turn-signal
 * stalk turns the on-board computer's pages while the map is on the whole
 * cluster, and held turns the setting on or off. The app starts with the
 * head unit (mguAppStartType autostart) so all of it works with the page
 * closed.
 *
 * The lifecycle (entry point, visibility, presses, shutdown) follows SSH
 * Wi-Fi's (apps/robertn_wifi_ssh/src/robertn_wifi_ssh.js), the display
 * language Maps on cluster's.
 */
'use strict';

const OnlineApp = require('oap-sdk/src/core/OnlineApp.js');
const logging = require('oap-sdk/src/logging/logging');
const someipBuilders = require('oap-sdk/src/someip/someipBuilders');
const i18n = require('./i18n.js');
const { t } = i18n;
const { FullView, statusText } = require('./fullview.js');
const { BcWidget } = require('./bc_widget.js');

const logger = logging.getSDKLogger();

const PRESS_DEDUPE_MS = 400;
const STATE_NAME = 'ST_OnlineApps_FullView';
const ON_NAME = 'fvOn';
const STATUS_NAME = 'fvStatus';
const NAMES = [ON_NAME, STATUS_NAME];
const HMI_CONTEXT = ['de.bmw.infotainment.hmi.hmicontext.HMIContext', 'HMI_CID'];

class FullViewApp extends OnlineApp {
    constructor() {
        super();
        this._state = null;
        this._components = {};
        this._actionById = {};
        this._lastPress = {};
        this._written = {};
        this._visible = false;
        this._sawForeground = false;
        this._rhmiReady = false;
        this._shutdownPromise = null;
        /* the map on the whole cluster, page shown or not, with the
         * on-board computer's pages; a long press on the BC button turns it
         * on or off */
        this._bc = new BcWidget({ log: logger, someipBuilders });
        this._fullView = new FullView({ log: logger, someipBuilders, widget: this._bc });
        this._bc.on('long', () => this._toggle('BC button held'));
        this._fullView.on('change', () => this._render());

        this.on('initialized', () => {
            this._appInitialized()
                .catch((err) => logger.error(`robertn_fullview init failed: ${err && err.message}`));
        });
        this.on('shutdown', (reason) => this._handleShutdown(reason));
        this.on('error', (err) => logger.warn(`OnlineApp error: ${err && err.message}`));
        this.on('entryPointExecute', (uuid) => this._onEntryPointExecute(uuid));
        this.on('changeVisibility', (data) => {
            if (data && data.visible === false) {
                this._setVisible(false);
            }
        });
    }

    _appInitialized() {
        logger.info(`robertn_fullview ${this.getAppId()} v${this._packageJson.version} starting`);
        this._setupLanguage();
        this._fullView.start();
        this._bc.start();
        if (!this.rhmiApplication) {
            logger.info('no RhmiApplication for this start reason; initializing without a screen');
            return this.initialized();
        }
        const foregroundStart = this._startedForeground();
        return this._setupRhmi()
            .then(() => this._registerEntryPoints())
            .then(() => {
                if (foregroundStart) {
                    this.registerActive();
                }
                return this.initialized();
            })
            .then(() => {
                if (foregroundStart) {
                    this._sawForeground = true;
                    this._setVisible(true);
                }
                const lastUuid = this.getLastExecutedEntryPointUuid && this.getLastExecutedEntryPointUuid();
                return lastUuid ? this._onEntryPointExecute(lastUuid) : undefined;
            });
    }

    _startedForeground() {
        const FOREGROUND_REASONS = ['ENTRY_POINT', 'LUM', 'BOOKMARK', 'START_WIDGET', 'TRIGGER_HMI', 'SPEECH_COMMAND'];
        const data = this.getVisibilityData && this.getVisibilityData();
        const reason = (data && data.reason) || this.startReason;
        return FOREGROUND_REASONS.includes(reason);
    }

    /* The words (the page's and the on-board computer's pages') follow the
     * HMI's display language: read at start and on each change; English
     * until then, and without it. Never holds up the start. */
    _setupLanguage() {
        const [iface, instance] = HMI_CONTEXT;
        let proxy;
        Promise.resolve()
            .then(() => someipBuilders.buildTypedProxy(iface, instance))
            .then((p) => { proxy = p; return proxy.init(); })
            .then(() => proxy.waitUntilAvailable())
            .then(() => proxy.currentDisplayLanguage.subscribe((v) => this._displayLanguage(v)))
            .then(() => proxy.currentDisplayLanguage.getValue())
            .then((v) => this._displayLanguage(v))
            .catch((err) => logger.warn(`display language unavailable from ${iface}: ${err && err.message}`));
    }

    _displayLanguage(value) {
        if (i18n.setHmiLanguage(value)) {
            /* the on-board computer's pages are made again in it at the full view's next update */
            logger.info(`display language ${value}: ${i18n.language()}`);
            this._render();
        }
    }

    /* ---- RHMI ---- */
    _setupRhmi() {
        const rhmi = this.rhmiApplication;
        this._state = rhmi.getByName(STATE_NAME);
        if (!this._state) {
            return Promise.reject(new Error(`uiDescription has no ${STATE_NAME}`));
        }
        NAMES.forEach((name) => { this._components[name] = rhmi.getByName(name); });
        const missing = NAMES.filter((name) => !this._components[name]);
        if (missing.length) {
            return Promise.reject(new Error(`uiDescription lacks ${missing.join(', ')}`));
        }
        this._bind(ON_NAME, () => {
            /* the HMI ticks or unticks the box itself; the setting decides */
            delete this._written[`selected:${ON_NAME}`];
            this._toggle('the box');
        });
        rhmi.on('userEvent', (ev) => {
            const entry = ev && ev.eventType === 'ACTION' && this._actionById[Number(ev.sourceId)];
            if (entry) {
                this._press(entry.name, entry.handler);
            }
        });
        rhmi.on('applicationStackChanged', (stack) => {
            const keys = stack && typeof stack === 'object' ? Object.keys(stack) : [];
            if (!keys.length) {
                return;
            }
            if (Object.prototype.hasOwnProperty.call(stack, 'ROOT_APP')) {
                this._sawForeground = true;
                this._setVisible(true);
            } else if (this._sawForeground) {
                this._setVisible(false);
            }
        });
        rhmi.on('restoreHmi', () => {
            logger.info('RESTORE_HMI: re-pushing page content');
            this._written = {};
            this._render();
        });
        this._state.on('visible', (event) => {
            const v = event && (event.visible === true || event.visible === 'true' || event.visible === 1 || event.visible === '1');
            if (v) {
                this._sawForeground = true;
            }
            this._setVisible(!!v);
        });
        return Promise.resolve(this._state.updateResources()).then(() => {
            logger.info(`page ready: ${NAMES.length} components found`);
            this._rhmiReady = true;
            this._render();
        });
    }

    _bind(name, handler) {
        const comp = this._components[name];
        let id = null;
        try {
            id = comp.getId();
        } catch (e) {
            id = null;
        }
        if (id !== null) {
            this._actionById[Number(id)] = { name, handler };
        }
        comp.on('action', () => this._press(name, handler));
    }

    _press(name, handler) {
        const now = Date.now();
        if (now - (this._lastPress[name] || 0) < PRESS_DEDUPE_MS) {
            return;
        }
        this._lastPress[name] = now;
        logger.info(`BUTTON ACTION ${name}`);
        try {
            handler();
        } catch (err) {
            logger.warn(`${name} failed: ${err && err.message}`);
        }
    }

    /* The setting the other way: from the box or the BC button. */
    _toggle(by) {
        if (this._shutdownPromise) {
            return;
        }
        const on = !this._fullView.setting();
        logger.info(`${by}: the map on the whole cluster ${on ? 'on' : 'off'}`);
        this._fullView.setSetting(on);
        this._render();
    }

    _registerEntryPoints() {
        const descriptions = (this.appDescription && this.appDescription.application.entryPoints) || [];
        const ours = this.getEntryPoints().find((ep) => descriptions.some((d) => d.uuid === ep.getDescription().uuid));
        if (!ours) {
            return Promise.reject(new Error('no entry point handed over by the manager'));
        }
        const description = ours.getDescription();
        return ours.init()
            .then(() => this.rhmiApplication.mapEntryState(description.uuid, this._state))
            .then(() => ours.setAvailability('ENABLED'))
            .then(() => logger.info(`entry point ${description.name} ENABLED`));
    }

    _onEntryPointExecute(uuid) {
        if (this._shutdownPromise || !this.rhmiApplication || !uuid) {
            return Promise.resolve();
        }
        this._sawForeground = true;
        this._setVisible(true);
        return Promise.resolve(this.rhmiApplication.openEntryState(uuid))
            .catch((err) => logger.warn(`openEntryState failed: ${err && err.message}`));
    }

    /* ---- visibility ---- */
    _setVisible(visible) {
        if (this._shutdownPromise || this._visible === visible) {
            return;
        }
        this._visible = visible;
        logger.info(`page ${visible ? 'visible' : 'hidden'}`);
        this._reportVisibilityStatus(visible);
        if (visible) {
            this._render();
        }
    }

    _reportVisibilityStatus(visible) {
        if (!this._initialized || !this._appStatusService) {
            return;
        }
        const reports = visible ?
            [this.registerActive(), this.registerHmiVisible()] :
            [this.unregisterHmiVisible(), this.registerInactive()];
        reports.forEach((report) => Promise.resolve(report).catch((err) =>
            logger.warn(`app status report failed: ${err && err.message}`)));
    }

    /* ---- rendering ---- */
    _write(name, text) {
        if (this._written[name] !== text) {
            this._written[name] = text;
            Promise.resolve(this._components[name].setValue(0, 'Text', text, 'Text'))
                .catch((err) => logger.warn(`${name} render failed: ${err && err.message}`));
        }
    }

    _setSelected(name, selected) {
        const key = `selected:${name}`;
        if (this._written[key] !== selected) {
            this._written[key] = selected;
            Promise.resolve(this._components[name].setValue(0, 'eParam_RowSelected', selected, 'Bool'))
                .catch((err) => logger.warn(`${name} select failed: ${err && err.message}`));
        }
    }

    _render() {
        if (!this._rhmiReady || this._shutdownPromise) {
            return;
        }
        const s = this._fullView.status();
        this._write(ON_NAME, t('Map on the whole cluster'));
        this._setSelected(ON_NAME, s.on);
        this._write(STATUS_NAME, statusText(s));
    }

    /* ---- shutdown ---- */
    _handleShutdown(reason) {
        if (this._shutdownPromise) {
            return this._shutdownPromise;
        }
        logger.info(`robertn_fullview shutdown: ${JSON.stringify(reason)}`);
        this._fullView.stop();
        this._bc.stop();
        this._shutdownPromise = Promise.resolve()
            .then(() => this.destroyBundles().catch((err) => logger.info(`destroyBundles: ${err && err.message}`)))
            .then(() => process.exit(0));
        return this._shutdownPromise;
    }
}

const app = new FullViewApp();
app.start().catch((err) => {
    /* Stays resident so the manager can stop or restart it. */
    logger.error(`robertn_fullview failed to start: ${err && err.message}`);
});
