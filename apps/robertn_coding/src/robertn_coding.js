// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Coding: the car's modules, their features and fields, coding, backups and restore, through the coding
 * service (native/coding). One page: a title, a status line and 12 rows that src/screens.js fills.
 *
 * Reads /dev/shm/coding/status.json, /var/opt/coding/state/car.json and <addr>.json, /var/opt/coding/backups/index.json;
 * writes /dev/shm/coding/request (by rename). The lifecycle follows the Coding test app.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const OnlineApp = require('oap-sdk/src/core/OnlineApp.js');
const logging = require('oap-sdk/src/logging/logging');
const { Screens, ROWS, jsonCache } = require('./screens.js');

const logger = logging.getSDKLogger();

const RUN = '/dev/shm/coding';
const STATE = '/var/opt/coding/state';
const BACKUPS = '/var/opt/coding/backups/index.json';
const POLL_MS = 500;
const PRESS_DEDUPE_MS = 400;
const STATE_NAME = 'ST_OnlineApps_Coding';
const STATUS_NAME = 'cdStatus';
const ROW_NAMES = Array.from({ length: ROWS }, (_, i) => `cdRow${i + 1}`);
const NAMES = [STATUS_NAME].concat(ROW_NAMES);

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return null;
    }
}
function hx2(n) { return ('0' + n.toString(16).toUpperCase()).slice(-2); }
/* The state files are parsed again only when they change (the BDC's is 1.7 MB, the poll runs twice a second). */
const readState = jsonCache(fs);

function data() {
    const cache = {};
    const idx = readJson(BACKUPS);
    return {
        status: readJson(path.join(RUN, 'status.json')),
        car: readState(path.join(STATE, 'car.json')),
        module: (addr) => {
            if (!(addr in cache)) cache[addr] = readState(path.join(STATE, hx2(addr) + '.json'));
            return cache[addr];
        },
        backups: (idx && idx.backups) || []
    };
}

class CodingApp extends OnlineApp {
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
        this._shutdownPromise = null;
        this._screens = new Screens();

        this.on('initialized', () => {
            this._appInitialized()
                .catch((err) => logger.error(`robertn_coding init failed: ${err && err.message}`));
        });
        this.on('shutdown', (reason) => this._handleShutdown(reason));
        this.on('error', (err) => logger.warn(`OnlineApp error: ${err && err.message}`));
        this.on('entryPointExecute', (uuid) => this._onEntryPointExecute(uuid));
        this.on('changeVisibility', (d) => {
            if (d && d.visible === false) {
                this._setVisible(false);
            }
        });
    }

    _appInitialized() {
        logger.info(`robertn_coding ${this.getAppId()} v${this._packageJson.version} starting`);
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
        const d = this.getVisibilityData && this.getVisibilityData();
        const reason = (d && d.reason) || this.startReason;
        return FOREGROUND_REASONS.includes(reason);
    }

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
        ROW_NAMES.forEach((name, i) => this._bind(name, () => this._row(i)));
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

    /* A row pressed: the model moves, and when it asks the service, the request is written. */
    _row(i) {
        const cmd = this._screens.press(i, data());
        if (cmd && cmd.request) {
            const tmp = path.join(RUN, `request.${process.pid}.tmp`);
            try {
                fs.writeFileSync(tmp, JSON.stringify(cmd.request));
                fs.renameSync(tmp, path.join(RUN, 'request'));
                logger.info(`asked the service: ${cmd.request.action}`);
            } catch (err) {
                logger.warn(`request failed: ${err && err.message}`);
                try {
                    fs.unlinkSync(tmp);
                } catch (e) {
                    /* never made */
                }
            }
        }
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

    _write(name, text) {
        if (this._written[name] !== text) {
            this._written[name] = text;
            Promise.resolve(this._components[name].setValue(0, 'Text', text, 'Text'))
                .catch((err) => logger.warn(`${name} render failed: ${err && err.message}`));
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
        let v;
        try {
            v = this._screens.render(data());
        } catch (err) {
            logger.warn(`render failed: ${err && err.message}`);
            v = { status: `Something went wrong: ${err && err.message}`, rows: [] };
        }
        this._write(STATUS_NAME, v.status);
        ROW_NAMES.forEach((name, i) => {
            const row = v.rows[i];
            this._write(name, row ? row.text : '');
            this._setVisibleComp(name, !!row);
            this._setEnabled(name, !!(row && row.enabled));
        });
    }

    _handleShutdown(reason) {
        if (this._shutdownPromise) {
            return this._shutdownPromise;
        }
        logger.info(`robertn_coding shutdown: ${JSON.stringify(reason)}`);
        clearInterval(this._pollTimer);
        this._shutdownPromise = Promise.resolve()
            .then(() => this.destroyBundles().catch((err) => logger.info(`destroyBundles: ${err && err.message}`)))
            .then(() => process.exit(0));
        return this._shutdownPromise;
    }
}

const app = new CodingApp();
app.start().catch((err) => {
    /* Stays resident so the manager can stop or restart it. */
    logger.error(`robertn_coding failed to start: ${err && err.message}`);
});
