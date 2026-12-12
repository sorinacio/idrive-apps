// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const CRITICAL = ['ACSM', 'DSC', 'EPS', 'DME', 'DDE', 'EGS', 'VTG', 'EHC', 'VDP'];
function isCritical(name) { return !name || CRITICAL.some((p) => String(name).toUpperCase().indexOf(p) === 0); }
module.exports = { isCritical, CRITICAL };
