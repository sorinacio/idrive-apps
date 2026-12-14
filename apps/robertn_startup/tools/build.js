// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * App startup's release build (release.json "build"): its committed package tree packed into
 * robertn_startup@<version>.tgz. The tree is made by `node tools/kit_stage.js apps/robertn_startup` (the MGU App Kit,
 * kit/); this only packs it. The head unit makes node_modules/oap-sdk at install.
 */
const path = require('path');
const { packApp } = require('../../../tools/kit_pack.js');

try {
    console.log(JSON.stringify(packApp(path.join(__dirname, '..')), null, 2));
} catch (e) {
    console.error(`build: ${e.message}`);
    process.exitCode = 1;
}
