// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * SSH Wi-Fi: one page that switches the SSH over Wi-Fi tool (native/wifi-ssh)
 * on and off and says whether the head unit's SSH is open, on which network,
 * at which address and ports.
 *
 * The tool keeps DIR/status.json (status_text.js says what it holds); the
 * box writes "on" or "off" to DIR/request (by rename), which the tool takes
 * within a second. The page reads the status every POLL_MS while it shows.
 *
 * The lifecycle (entry point, visibility, presses, shutdown) follows Maps on
 * cluster's (apps/robertn_waze_cluster/src/robertn_waze_cluster.js).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const OnlineApp = require('oap-sdk/src/core/OnlineApp.js');
const logging = require('oap-sdk/src/logging/logging');
const { page, ASK_MS } = require('./status_text.js');

const logger = logging.getSDKLogger();

const DIR = '/dev/shm/wifi-ssh';
const STATUS_FILE = path.join(DIR, 'status.json');
const REQUEST_FILE = path.join(DIR, 'request');
const POLL_MS = 1000;
const PRESS_DEDUPE_MS = 400;
const STATE_NAME = 'ST_OnlineApps_WifiSsh';
const ON_NAME = 'wsshOn';
const STATUS_NAME = 'wsshStatus';
const ADDRESS_NAME = 'wsshAddress';
const NETWORK_NAME = 'wsshNetwork';
const NAMES = [ON_NAME, STATUS_NAME, ADDRESS_NAME, NETWORK_NAME];

function readStatus() {
    try {
        return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
    } catch (e) {
        return null;
    }
}

class WifiSshApp extends OnlineApp {
    constructor() {
        super();
        this._state = null;
        this._components = {};
        this._actionById = {};
        this._lastPress = {};
        this._written = {};
        this._visible = false;
        this._sawForeground = false;
        this._pollTimer = null;
        this._asked = null;        /* true/false while a press is on its way */
        this._askedAt = 0;
        this._shutdownPromise = null;

        this.on('initialized', () => {
            this._appInitialized()
                .catch((err) => logger.error(`robertn_wifi_ssh init failed: ${err && err.message}`));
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
        logger.info(`robertn_wifi_ssh ${this.getAppId()} v${this._packageJson.version} starting`);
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
            /* the HMI ticks or unticks the box itself; the tool's status decides */
            delete this._written[`selected:${ON_NAME}`];
            this._toggle();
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

    /* The box pressed: the other state asked of the tool. */
    _toggle() {
        const now = Date.now();
        const p = page(readStatus(), now, this._pending(now));
        if (!p.enabled) {
            this._render();
            return;
        }
        const want = !p.ticked;
        const tmp = `${REQUEST_FILE}.${process.pid}.tmp`;
        try {
            fs.writeFileSync(tmp, want ? 'on' : 'off');
            fs.renameSync(tmp, REQUEST_FILE);
            this._asked = want;
            this._askedAt = now;
            logger.info(`asked the tool: ${want ? 'on' : 'off'}`);
        } catch (err) {
            logger.warn(`request failed: ${err && err.message}`);
            try {
                fs.unlinkSync(tmp);
            } catch (e) {
                /* never made */
            }
        }
        this._render();
    }

    _pending(now) {
        if (this._asked !== null && now - this._askedAt > ASK_MS) {
            this._asked = null;
        }
        return this._asked;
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

    /* ---- visibility: the status read every POLL_MS while the page shows ---- */
    _setVisible(visible) {
        if (this._shutdownPromise || this._visible === visible) {
            return;
        }
        this._visible = visible;
        logger.info(`page ${visible ? 'visible' : 'hidden'}`);
        this._reportVisibilityStatus(visible);
        clearInterval(this._pollTimer);
        this._pollTimer = null;
        if (visible) {
            this._render();
            this._pollTimer = setInterval(() => this._render(), POLL_MS);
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

    _setEnabled(name, enabled) {
        const key = `enabled:${name}`;
        if (this._written[key] !== enabled) {
            this._written[key] = enabled;
            const comp = this._components[name];
            Promise.resolve(comp.setEnabled ? comp.setEnabled(enabled) : comp.setProperty('Enabled', enabled ? 1 : 0, 'UInt'))
                .catch((err) => logger.warn(`${name} enable failed: ${err && err.message}`));
        }
    }

    _setVisibleComp(name, visible) {
        const key = `visible:${name}`;
        if (this._written[key] !== visible) {
            this._written[key] = visible;
            Promise.resolve(this._components[name].setVisible(visible))
                .catch((err) => logger.warn(`${name} visibility failed: ${err && err.message}`));
        }
    }

    _render() {
        if (!this._state || this._shutdownPromise) {
            return;
        }
        const now = Date.now();
        const s = readStatus();
        const pending = this._pending(now);
        if (pending !== null && s && s.on === pending) {
            this._asked = null;
        }
        const p = page(s, now, this._asked);
        this._write(ON_NAME, 'SSH over Wi-Fi');
        this._setSelected(ON_NAME, p.ticked);
        this._setEnabled(ON_NAME, p.enabled);
        [[STATUS_NAME, p.status], [ADDRESS_NAME, p.address], [NETWORK_NAME, p.network]].forEach(([name, text]) => {
            this._write(name, text);
            this._setVisibleComp(name, text !== '');
        });
    }

    /* ---- shutdown ---- */
    _handleShutdown(reason) {
        if (this._shutdownPromise) {
            return this._shutdownPromise;
        }
        logger.info(`robertn_wifi_ssh shutdown: ${JSON.stringify(reason)}`);
        clearInterval(this._pollTimer);
        this._shutdownPromise = Promise.resolve()
            .then(() => this.destroyBundles().catch((err) => logger.info(`destroyBundles: ${err && err.message}`)))
            .then(() => process.exit(0));
        return this._shutdownPromise;
    }
}

const app = new WifiSshApp();
app.start().catch((err) => {
    /* Stays resident so the manager can stop or restart it. */
    logger.error(`robertn_wifi_ssh failed to start: ${err && err.message}`);
});
