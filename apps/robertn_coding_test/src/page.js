// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* The Coding test page from the coding-test tool's status
 * (/dev/shm/coding-test/status.json: { busy, action, lines, block, value,
 * updated }, rewritten as a run goes and every few seconds otherwise is not
 * needed: the tool writes it at start and at each step).
 *
 *   page(status, now, asked) -> { enabled, status, lines: [10 strings] }
 *
 * status: the parsed file or null; asked: the action pressed and not yet
 * taken, or null. No file: the tool is not installed or not running. */

const LINES = 10;
const ROW_CHARS = 90;
const NAMES = { read: 'Read', write5: 'Try 5 flashes', write3: 'Back to 3 flashes' };

function row(s) {
    const flat = String(s || '').replace(/\s+/g, ' ');
    return flat.length > ROW_CHARS ? flat.slice(0, ROW_CHARS - 1) + '…' : flat;
}

function page(s, now, asked) {
    const lines = [];
    if (!s || typeof s.updated !== 'number') {
        return { enabled: false, status: 'The Coding test (BDC) tool is not running: install it from the Store, then restart the head unit',
            lines: Array(LINES).fill('') };
    }
    const all = (s.lines || []).map(row);
    /* the last LINES lines of the run */
    const shown = all.slice(-LINES);
    for (let i = 0; i < LINES; i++) lines.push(shown[i] || '');
    let status;
    if (s.busy) status = `Running: ${NAMES[s.action] || s.action}…`;
    else if (asked) status = `Asked: ${NAMES[asked] || asked}…`;
    else if (!s.action) status = 'Ready. Nothing sent yet.';
    else status = `Done: ${NAMES[s.action] || s.action}` + (s.value === 1 ? ' (3 flashes now)' : s.value === 2 ? ' (5 flashes now)' : '');
    return { enabled: !s.busy && !asked, status, lines };
}

module.exports = { page, LINES, ROW_CHARS };
