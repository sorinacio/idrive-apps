# fullview

The root part of FullView, the app that shows the phone's map over the
whole instrument cluster (cluster-render's `panel` target) with its text in
BMW's own font. It does two things the app cannot do itself, once at every
start of the head unit. Root, node 8, `fullview.service`. No network, no
ports. It requires `mgu-deploy` 0.8.35 (install hooks) and
`cluster-render` 0.9.7.

| Where | What |
|---|---|
| `/dev/shm/fullview/BMWTARG.ttf` | BMW's font, `0644` in a folder of root's, `0755` |
| `/var/opt/cluster-render/cluster-render.local.conf` | `panel_yield_slots = 0x202` and `panel_yield_ms = 1500`, each unless the file sets it already |

## BMW's font

The head unit's `BMWTARG.ttf` is on BMW's partition, which the app cannot
read (`drwxrwx--- sps_8000:mgu_data`). The first of
`/mnt/dataro/dataro1/hmi/common/font/BMWTARG.ttf` and
`/mnt/dataro/dataro2/hmi/common/font/BMWTARG.ttf` that reads (a regular
file, not empty) is copied to `/dev/shm/fullview/BMWTARG.ttf`: written to a
new file in that folder and renamed over it, only when the copy is missing
or differs in size or bytes. `/dev/shm` is emptied at every start, so the
service copies it at every start. When neither can be read yet (dataro
mounted late), it tries again every 10 s for up to 5 minutes, and then
gives up until the next start. The journal has one line per outcome:

```
journalctl -u fullview
fullview: BMW font: /mnt/dataro/dataro1/hmi/common/font/BMWTARG.ttf (… bytes) copied to /dev/shm/fullview/BMWTARG.ttf
```

## The panel and the steering wheel's lists

The steering wheel's phone and media lists show on the cluster in slot
0x202. With the map over the whole cluster, asking for the panel again while
they showed closed them after about a second (seen on a G05). With
`panel_yield_slots = 0x202` the panel steps aside while they show and comes
back `panel_yield_ms` (1500 ms) after they go, as the HUD does for its
pop-ups (cluster-render's `cluster-render.conf`, `hud_yield_slots`).

These are owner settings, so they go in cluster-render's local conf (its
drop-ins take only `id8_` keys). The tool adds each key the file does not
set (with `=` or `+=`, anywhere in it), as one line at the top of the file,
and changes nothing else; a line of the owner's further down always wins.
It makes the file (`root:root 0644`, readable by cluster-render's user
`hmi_5000`) when it is missing, and leaves alone a file that is a symlink or
has a line cluster-render refuses. Each line it adds ends with a comment
that marks it as the tool's:

```
panel_yield_slots = 0x202 # fullview: the panel steps aside for the steering wheel's lists (removed with the tool)
panel_yield_ms = 1500 # fullview: and comes back 1.5 s after they go (removed with the tool)
```

**cluster-render reads the file only when it starts, so the lines take
effect at the next head-unit start.** After an install the Store shows a
restart pending. To keep the panel shown over the lists, set
`panel_yield_slots =` (empty) in the file yourself: a key the owner sets is
never changed or added again.

How cluster-render reads the file (`native/cluster-render/src/config.cpp`),
which the tool follows: one setting per line; `#` starts a comment anywhere
on a line; spaces, tabs and a `\r` (CRLF) around keys and values are
ignored; the last line that sets a key wins; a line without `=`, or an
unknown key, stops cluster-render (exit 2). The tool's lines take the
file's line ends.

## Install, start and removal

- **Install and update:** the deploy tool runs `fullview.js activate` as
  root: the local conf's lines and the font, once. Its last line on stdout
  is its result (`{"status", "reboot"}`, `reboot` only when the local conf
  changed). It also (re)starts `fullview.service`, which does the same
  again and finds nothing to do.
- **Every start:** `fullview.service` (`Type=simple`, enabled in
  `multi-user.target`, nothing waits for it) runs `fullview.js boot`: the
  local conf, then the font with its retries, and exits. It stays active
  once it has exited (`RemainAfterExit`), and any end counts as a success,
  so it never stops or fails while the head unit runs.
- **Removal** (and before a rollback or a downgrade): the deploy tool runs
  `fullview.js deactivate`, which takes out of the local conf exactly the
  lines above, byte for byte, wherever they are, and nothing else; a line
  the owner changed stays. A file left with nothing else in it is removed
  (cluster-render reads a missing local conf as an empty one). The font's
  copy in `/dev/shm` stays until the next start. cluster-render keeps the
  settings until its next start.

Both hooks exit 0 whatever happens; the status says what was not done.

## Test

`node native/fullview/test/run_all.js` (temp folders, `FULLVIEW_*`
variables for the paths and times). `test_parser.js` builds
cluster-render's own settings code with a C++ compiler and has it read
every file the tool writes; it is skipped without one.
