# The MGU App Kit (vendored)

From [cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps) `kit/`, commit
`17c89f12794dd1dc4bec88733af8da9258181270`, under the MIT licence (`LICENSE` here, and
`LICENSES/MIT-mgu-app-kit.txt`).

The kit draws an app's page with drawing commands that the head unit's GPU renderer draws (`runtime/display.js`,
`runtime/record.js`). Without a renderer, the same commands go to the HMI as PNG images. `tools/build.py` makes the
installable package from an app's `app.json`.

**What is here**
- `LICENSE`: the upstream repository's, at its root, which covers its kit.
- `platform/` and `runtime/`, without `runtime/locales/`: the apps are English, and the build reads those
  catalogs only for other languages.
- From `tools/`: `build.py` and what it uses (`localize.py`, `pack_data.py`, `locale-revisions.json`, `make_icon.js`,
  `oapgen/`).
- Nothing of the renderer (`renderd/`), the emulator (`emu/`) or the icons.

**Rules**
- These files are not edited. `node tools/kit_vendor.js --check` fails when one is, and `UPSTREAM.json` holds their
  sha256.
- To move to another upstream commit, run `node tools/kit_vendor.js <checkout at that commit>`, then stage every kit app
  again (`node tools/kit_stage.js apps/<id>`).

**Who uses it:** `apps/robertn_startup` (`ui/`), built with `tools/kit_stage.js`.
