// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Robert Nisipeanu
'use strict';
/**
 * Offline check of the app's languages (src/i18n.js, locales/*.json and
 * what tools/gen_locales.js writes from them), as Maps on cluster's
 * tools/test_i18n.js: every word the app shows (the src/*.js t() literals
 * and the RHMI string ids' English) is a key, and every t() call is one of
 * those; every locale is one of the Store's languages with the oap-sdk's
 * text file names, and has a translation of every key with the same {n}
 * placeholders and no other; src/locales.js and the RHMI text files are as
 * the tool writes them, one for each HMI display language; the HMI's
 * display language picks the locale, English for any other.
 *
 *   node tools/test_i18n.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const HERE = path.join(__dirname, '..');
const SRC = path.join(HERE, 'src');
const TREE = path.join(HERE, JSON.parse(fs.readFileSync(path.join(HERE, 'mgu-app.json'), 'utf8')).tree);
const locales = require('./gen_locales.js');
const i18n = require(path.join(SRC, 'i18n.js'));

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepStrictEqual(got, want, msg); };
const lf = (s) => s.replace(/\r\n/g, '\n');

/* ---- the words the app shows ---- */
const used = new Set();
const literal = /\bt\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1\s*[,)]/g;
const MODULES = JSON.parse(fs.readFileSync(path.join(HERE, 'mgu-app.json'), 'utf8')).modules
    .filter((m) => !/locales\.js$|i18n\.js$|cluster_render_\w+\.js$/.test(m));
MODULES.forEach((m) => {
    const name = path.basename(m);
    const s = fs.readFileSync(path.join(HERE, m), 'utf8');
    let x;
    while ((x = literal.exec(s))) {
        used.add(x[2].replace(/\\'/g, '\''));
    }
    eq(s.match(/\bt\((?!\s*['"])[^)]*\)/g) || [], [], `${name}: every t() is of a word written out`);
});
Object.values(locales.RHMI_TEXTS).forEach((w) => used.add(w));
['Map on the whole cluster', 'Off', 'Waiting for the phone', 'Average consumption', 'Map on whole cluster', 'Waiting: {0}']
    .forEach((w) => ok(used.has(w), `"${w}" is a key`));

/* ---- each locale ---- */
// the oap-sdk's text file of each HMI display language (CommonTypesConverters LANGUAGE_SOMEIP_TO_TS_MAP)
const SDK_TEXTS = {
    ARABISCH: 'ar_AE', CHINESISCH_SIMPLE: 'zh_CN', CHINESISCH_TRADITIONELL: 'zh_TW', DAENISCH: 'da_DK', DEUTSCH: 'de_DE',
    ENGLISCH__UK: 'en_GB', ENGLISCH__US: 'en_US', FINNISCH: 'fi_FI', FLAEMISCH: 'nl_BE', FRANZOESISCH: 'fr_FR',
    FRANZOESISCH__CA: 'fr_CA', GRIECHISCH: 'el_GR', HEBRAEISCH_IVRIT: 'he_IL', INDONESISCH: 'id_ID', ITALIENISCH: 'it_IT',
    JAPANISCH: 'ja_JP', KANTONESISCH_SIMPLE: 'zh_yue_Hans_CN', KANTONESISCH_TRADITIONELL: 'zh_yue_Hant_CN', KOREANISCH: 'ko_KR',
    NIEDERLAENDISCH: 'nl_NL', NORWEGISCH: 'no_NO', POLNISCH: 'pl_PL', PORTUGIESISCH: 'pt_PT', PORTUGIESISCH__BR: 'pt_BR',
    RUMAENISCH: 'ro_RO', RUSSISCH: 'ru_RU', SCHWEDISCH: 'sv_SE', SLOWAKISCH: 'sk_SK', SLOWENISCH: 'sl_SI', SPANISCH: 'es_ES',
    SPANISCH__US: 'es_MX', THAI: 'th_TH', TSCHECHISCH: 'cs_CZ', TUERKISCH: 'tr_TR', UKRAINISCH: 'uk_UA', UNGARISCH: 'hu_HU',
    VIETNAMESISCH: 'vi_VN'
};
// the Store's languages (mgu-store apps/robertn_store/locales)
const CODES = ['ar', 'cs', 'da', 'de', 'el', 'es', 'es-US', 'fi', 'fr', 'fr-CA', 'he', 'hu', 'id', 'it', 'ja', 'ko', 'nb', 'nl',
    'pl', 'pt', 'pt-BR', 'ro', 'ru', 'sk', 'sl', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-CN', 'zh-TW'];
const placeholders = (s) => (s.match(/\{\d+\}/g) || []).sort();
const all = locales.read();
eq(all.map((l) => l.code).sort(), CODES.slice().sort(), 'the Store\'s languages');
eq(lf(fs.readFileSync(locales.OUT, 'utf8')), locales.source(), 'src/locales.js as tools/gen_locales.js writes it');
eq(i18n.codes(), all.map((l) => l.code), 'every locale in the app');
const runtime = locales.runtimeFiles();
eq(fs.readdirSync(locales.LOCALES_DIR).sort(), Object.keys(runtime).sort(), 'one runtime locale file per language, no other');
Object.keys(runtime).forEach((n) => eq(lf(fs.readFileSync(path.join(locales.LOCALES_DIR, n), 'utf8')), runtime[n],
    `package/locales/${n}: as tools/gen_locales.js writes it`));
const TEXTS = path.join(TREE, 'rhmiData', 'variantGroups', 'Common', 'texts');
const readText = (name) => JSON.parse(fs.readFileSync(path.join(TEXTS, `${name}.json`), 'utf8'));
const generated = locales.texts();
const untranslated = [];
all.forEach((l) => {
    const n = `${l.code}.json`;
    ok(Array.isArray(l.hmiLanguages) && l.hmiLanguages.length && l.hmiLanguages.every((h) => SDK_TEXTS[h]), `${n}: hmiLanguages`);
    eq(l.rhmiTexts, l.hmiLanguages.map((h) => SDK_TEXTS[h]), `${n}: rhmiTexts, the oap-sdk's file of each of its HMI languages`);
    eq(Object.keys(l).sort(), ['code', 'hmiLanguages', 'rhmiTexts', 'words'], `${n}: hmiLanguages, rhmiTexts, words`);
    Object.keys(l.words).forEach((k) => {
        ok(typeof l.words[k] === 'string' && l.words[k].trim() !== '', `${n}: "${k}" is translated`);
        eq(placeholders(l.words[k]), placeholders(k), `${n}: "${k}" has the placeholders of its English`);
        ok(!/[​-‏‪-‮⁠-⁤⁦-⁩﻿]/.test(l.words[k]), `${n}: "${k}" has no hidden characters`);
        eq(l.words[k], l.words[k].normalize('NFC'), `${n}: "${k}" is NFC`);
    });
    eq(Object.keys(l.words).filter((k) => !used.has(k)), [], `${n}: translations of words the app does not show`);
    const missing = Array.from(used).filter((k) => !Object.prototype.hasOwnProperty.call(l.words, k));
    if (missing.length) {
        untranslated.push(`${n}: ${missing.join(', ')}`);
    }
    l.rhmiTexts.forEach((name) => eq(readText(name), generated[`${name}.json`], `${name}.json: as tools/gen_locales.js writes it`));
});
['en_GB', 'en_US'].forEach((name) => eq(readText(name), locales.RHMI_TEXTS, `${name}.json: English`));
eq(JSON.parse(fs.readFileSync(path.join(TREE, 'rhmiData', 'application.json'), 'utf8')).application.defaultLanguage, 'en_GB',
    'application.json: English by default');
const covered = ['ENGLISCH__UK', 'ENGLISCH__US'].concat(...all.map((l) => l.hmiLanguages));
eq(covered.slice().sort(), Object.keys(SDK_TEXTS).sort(), 'every HMI display language, once');
eq(fs.readdirSync(TEXTS).sort(), Object.keys(SDK_TEXTS).map((h) => `${SDK_TEXTS[h]}.json`).sort(),
    'a text file for each HMI display language, no other');

/* ---- the display language ---- */
const deDisk = all.find((l) => l.code === 'de').words;
eq(i18n.language(), 'en', 'English at first');
ok(i18n.setHmiLanguage('DEUTSCH'), 'German loaded from package/locales/de.json');
eq([i18n.language(), i18n.t('Waiting: {0}', 'x')], ['de', deDisk['Waiting: {0}'].replace('{0}', 'x')], 'its words, with their arguments');
eq(i18n.t('Not a word the app has'), 'Not a word the app has', 'an unknown word: itself');
['ENGLISCH__UK', 'KLINGONISCH', null].forEach((v) => {
    i18n.setHmiLanguage('DEUTSCH');
    ok(i18n.setHmiLanguage(v), `${JSON.stringify(v)}: a change`);
    eq(i18n.language(), 'en', `${JSON.stringify(v)}: English`);
});

console.log(`i18n: ${all.length} locales, ${used.size} words, ${checks} checks pass`);
assert(!untranslated.length, `every locale needs a translation of every word:\n  ${untranslated.join('\n  ')}`);
console.log('i18n: every locale has every word');
