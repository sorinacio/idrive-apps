// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/**
 * A kit app's release build (apps/<id>/tools/build.js): its committed staged tree (package/, which the release names
 * <id>@<version>/) packed into apps/<id>/<id>@<version>.tgz with tools/oap_pack.js (the same bytes every time).
 * tools/kit_stage.js makes the tree; this only packs it.
 */
const fs = require('fs');
const path = require('path');
const { pack } = require('./oap_pack.js');

function packApp(appDir) {
    const id = path.basename(path.resolve(appDir));
    const named = fs.readdirSync(appDir).filter((n) => n.startsWith(id + '@') && fs.statSync(path.join(appDir, n)).isDirectory());
    const tree = path.join(appDir, named.length ? named[0] : 'package');
    const pkg = JSON.parse(fs.readFileSync(path.join(tree, 'package.json'), 'utf8'));
    if (pkg.name !== id) throw new Error(`${tree}/package.json names ${pkg.name}, not ${id}`);
    const artifact = `${id}@${pkg.version}.tgz`;
    const files = pack(tree, path.join(appDir, artifact));
    return { artifact, files: files.length };
}

module.exports = { packApp };
