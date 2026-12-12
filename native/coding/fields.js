// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* A field {start, end, mask}: one byte under a mask (value shifted down, two hex digits) or whole bytes (raw hex). */
function shiftOf(mask) { let s = 0; while (s < 8 && !((mask >> s) & 1)) s++; return s; }
function fieldValue(page, f) {
    if (f.start === f.end) return ('0' + ((page[f.start] & f.mask) >> shiftOf(f.mask)).toString(16).toUpperCase()).slice(-2);
    return page.slice(f.start, f.end + 1).toString('hex').toUpperCase();
}
function withField(page, f, hexValue) {
    const b = Buffer.from(page);
    if (f.start === f.end) {
        const v = parseInt(hexValue, 16), s = shiftOf(f.mask);
        if (isNaN(v) || ((v << s) & ~f.mask & 0xff) || (v << s) > 0xff) throw new Error('value ' + hexValue + ' does not fit mask ' + f.mask.toString(2));
        b[f.start] = (b[f.start] & ~f.mask & 0xff) | ((v << s) & f.mask);
        return b;
    }
    const v = Buffer.from(hexValue, 'hex');
    if (v.length !== f.end - f.start + 1) throw new Error('value ' + hexValue + ' does not fit bytes ' + f.start + '-' + f.end);
    v.copy(b, f.start);
    return b;
}
module.exports = { fieldValue, withField, shiftOf };
