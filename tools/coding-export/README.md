# coding-export

Turns your own psdzdata into the database the Coding app's service (`native/coding`) reads
on the MGU, pushes it there, and copies the car's coding backups back. Everything it writes
stays out of git (`.gitignore`): keys, layouts and names are derived from BMW data.

Needs Python 3.12, evocode with its `crypto` extra (`EVOCODE_PATH`, default
`%USERPROFILE%\Documents\Projects\bmw-coding-app\evocode`), OpenSSL 3 (Git for Windows has one)
and E-Sys's `resource.jar`.

```sh
cd tools/coding-export
python -m coding_export fetch-names                 # OpenCAFDMap names -> names-cache/
python -m coding_export build                       # psdzdata -> coding-db/ (incremental)
python -m coding_export push                        # coding-db/ -> /var/opt/coding/db on the MGU
python -m coding_export pull-backups                # /var/opt/coding/backups -> coding-backups/
python -m coding_export catalog-check               # catalog.json against every layout in coding-db/
python -m unittest discover -s tests -t . -v        # tests
```

`build` parses only the CAFD versions it has not built yet, then runs a names pass over the
ones it built before (OpenCAFDMap's names in `names-cache/`, groups also from their `*` rows),
and writes `ecus.json` (CAFD id → module, from `names-cache/names/*.tsv`) again.

`catalog.json` is the Coding app's simple list (schema 2; the design spec describes it). An
entry names a BMW parameter (`param`; an option by its FDL value label `fdl` only, or by `hex`
when it gives no `fdl`) or is pinned
to one layout. `build` copies it into the database and stops before parsing anything when it
is malformed. `catalog-check` reports each entry over the whole database: where a name is found
(layouts, CAFD ids), conflicts (one name on several fields of a layout) and options that do not
resolve, per CAFD; it exits 1 when a name is found nowhere. It reads the layouts and
`ecus.json` only, never `keys.json`.

`push` and `pull-backups` take more ssh options, for example a known_hosts file of your own
when the MGU's host key changes at every boot:

- `--ssh-opt UserKnownHostsFile=<file>` (repeatable): each is passed as `-o <option>`;
- `CODING_SSH_OPTS="-o UserKnownHostsFile=<file>"`: split as a shell would (so quote a path
  with spaces, and write Windows paths with `/`).
