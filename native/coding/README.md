# coding

The Coding app's service on the head unit (MGU). It finds the car's modules, backs up their
coding, codes them and restores them, and talks to the app through two files:

| File | |
|---|---|
| `/dev/shm/coding/request` | the app's request (JSON `{id, action, args}`, written by rename) |
| `/dev/shm/coding/status.json` | `{busy, job: {id, action, module, step, lines}, last: {id, action, ok, message}, boot: {ok, message, waiting?, tries, at}, updated}`; gone after a clean exit |
| `/var/opt/coding/state/car.json`, `state/<addr>.json` | the modules, their state, features and fields |
| `/var/opt/coding/state/job.json` | the job in progress (`{id, action, addr, started}`), gone when it ends |
| `/var/opt/coding/state/pending_verify.json` | the check that finishes after a head-unit reboot, with the `boot_id` it was written in |
| `/var/opt/coding/backups/` | every backup (baselines and pre-write backups), listed in `index.json` |
| `/var/opt/coding/log/<UTC>-<action>[-<addr>].txt` | each job's log, written line by line |

Actions: `scan {full}`, `backup {addr}`, `code {addr, changes, critical_confirmed}`,
`restore {addr, file, critical_confirmed}`, `restore_all {critical_confirmed}`, `verify {}`.

A module is always coded whole (every CAFD, then `31 01 0F 01`, the CPS and a restart): the
module erases every CAFD's CAF_ID and signature and its CPS on the first coding write.
Discovery and backups only read. The database (`/var/opt/coding/db`) comes from
`tools/coding-export push`; it holds keys and is never in git.

## Module states

- **Invalid** means only that a CAF_ID or a SIGNATURE is erased (a coding left incomplete): restore
  it, or code it (the job rewrites it whole). A SIGNATURE of all 00 or all FF counts as erased: the
  first 2E erases every CAFD's CAF_ID and SIGNATURE, and the module rewrites them CAFD by CAFD, so a
  write stopped after a CAF_ID and before its SIGNATURE leaves one. An invalid module is never
  baselined; its digest comes from its baseline.
- **Read only**: the CAF_IDs and SIGNATUREs are intact, but the module cannot be written with the
  database's key. The reason says why: no key for the BTLD, no NCD (or L3) key, a SIGNATURE the
  key's size does not fit, or `the database key does not reproduce its signature`. It is baselined
  like any readable module, and `restore_all` skips it (`read only: skipped`).
- Before calling a signature a mismatch, discovery tries the digests sha256, sha1 and md5, the
  key's own first. The one that verifies goes into the state (`digest`), and code and restore
  sign and check with it (the job log says which).
- Every job writes the module's state file and its entry in `state/car.json` (state, name,
  critical), so Home shows what the last job left.
- `code` and `restore` read the VIN (`22 F1 90`) with the SVK before anything is saved or sent,
  and refuse a module that answers another 17-character VIN. `code` also refuses a module whose
  VIN is not `car.json`'s.
- `/var/opt/coding`, `state` and `backups` are 0755 and `log` 0750 (set at every start); backups
  and `keys.json` stay 0600, the state files 0644.

## The run dir

`/dev/shm/coding` is `root:tm_oap_app` mode 2770: the apps' group can write requests, and only
root owns the directory. Nothing in it is trusted:

- At the start the service `lstat`s it. A link or anything that is not a directory is removed; a
  directory another user owns is moved to `/dev/shm/coding.bad.<ms>`. Only then is it created,
  chowned and chmodded.
- Without the `tm_oap_app` group it stays `root:root` 0700, the journal says why, and the app
  shows the service as not running. It is never world-writable.
- A request is claimed by renaming it to `request.<pid>.work`, then read only as a regular file
  of 64 KiB or less (`O_NOFOLLOW`, `O_NONBLOCK`). Its `id` must be 1-64 characters of
  `[A-Za-z0-9_.:-]` and its action one of the above. A request that cannot be read, is not JSON
  or has a bad `id` is answered `last: {id: null, action: null, ok: false, message: 'bad request: …'}`;
  a valid `id` with an unknown action keeps its `id`, with `action: null`.
- `status.json` is written through a fresh random tmp file opened `O_EXCL`, then renamed.

## Jobs, stops and restarts

- One job at a time. Each line goes at once to the job's log file and to the journal
  (`[<id>] <line>`); `status.json` keeps the last 200.
- `systemctl stop` and `systemctl restart` (a Store update) wait for the job in progress, its
  automatic restore included, then the service exits; `restore_all` stops before its next module
  (`not restored: the service was stopping`) and never restores the head unit after a stop. The
  unit gives it `TimeoutStopSec=600` and sends SIGTERM to node only (`KillMode=mixed`), so the
  job's `hmictl` keeps talking to the module. A second SIGTERM changes nothing. On a head-unit
  shutdown systemd stops other units at the same time, so a job may lose its link to the module
  before it ends; this is not promised there.
- A clean exit removes `status.json`, so the app shows the service as not running.
- If the service dies in a job anyway (a kill, a crash), `state/job.json` is left behind. At the
  next start `last` says `the service stopped during <action> on <addr>; scan and check the module`.
- Once a job has sent the head unit its `11 01` (coding or restoring 0x63, or a `restore_all`
  that ends with it), the service answers every request `the head unit is restarting` and sends
  nothing more until the reboot. While `pending_verify.json` exists, coding or restoring the head
  unit and `restore_all` are refused: `a check of the head unit is pending (it runs after its
  reboot)`.
- After the head unit coded itself and rebooted, the service runs the pending check when it
  starts. In the boot that wrote the file (`boot_id`) it sends nothing, starts no `hmictl`, and
  waits for the reboot; a boot id that cannot be read (null, stored or now) counts as unknown,
  and the check then runs. A check that could not read the module is tried again every 20 s for
  10 minutes, between the app's requests; any other outcome ends the tries. After a known reboot,
  a check that cannot run (no state, no layout, no key) removes the file and says
  `the check after the reboot could not run: …; the head unit was not checked`, so head-unit jobs
  are no longer refused; in a boot that cannot be told, the file stays and is checked again at the
  next start of the service. Each result goes to `boot` in `status.json`, never to `last`; the
  app's home screen shows it while it is not ok. Without `pending_verify.json` it starts no
  `hmictl`.

## Coding test

`coding-test` (the earlier test service) talks to the same modules through its own `hmictl`. The
two must never run jobs at the same time: a `coding-test` write during a coding job takes the
module out of its coding session mid-write. Stop `coding-test` (`systemctl stop coding-test`), or
uninstall it, before using Coding.

Test: `node native/coding/test/run_all.js` and
`node -r ./native/coding/test/no_bigint.js native/coding/test/run_all.js`.
