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
python -m unittest discover -s tests -t . -v        # tests
```

`build` parses only the CAFD versions it has not built yet, then runs a names pass over the
ones it built before (OpenCAFDMap's names in `names-cache/`, groups also from their `*` rows),
and writes `ecus.json` (CAFD id → module, from `names-cache/names/*.tsv`) again.

`push` and `pull-backups` take more ssh options, for example a known_hosts file of your own
when the MGU's host key changes at every boot:

- `--ssh-opt UserKnownHostsFile=<file>` (repeatable): each is passed as `-o <option>`;
- `CODING_SSH_OPTS="-o UserKnownHostsFile=<file>"`: split as a shell would (so quote a path
  with spaces, and write Windows paths with `/`).
