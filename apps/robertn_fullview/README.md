# Map on whole cluster (robertn_fullview)

The CarPlay or Android Auto map that Maps on cluster shows in BMW's map
window, over the whole instrument cluster instead: the map fills the middle
of the cluster and fades out along the dials, BMW's own dial rings and
bottom strip show through, the speed is drawn over the left dial and the
on-board computer's pages on the right. For iDrive 7 cars with the KOMBI4
cluster (the 1920x720 panel).

It is an app of its own, beside Maps on cluster: it changes nothing of
Maps on cluster, waze-on-cluster or cluster-render, and uninstalling it
puts everything back as it was.

## Using it

The app's page has one box, **Map on the whole cluster**, and a line under
it that says where the map is or why it is still in BMW's window. The box
is ticked once the app is installed (installing it is the choice); untick it
to keep the map in BMW's window.

The **BC button** on the turn-signal stalk, while the map is on the whole
cluster, turns the on-board computer's pages on the right: average
consumption, range, trip, and an empty page (the map alone). The page last
turned to is shown again after a restart. **Held** for 1.5 s it turns the
app on or off, as the box does. A press held between 1.2 and 1.5 s does
nothing (on BMW's own widget a long press resets the average shown). The app
starts with the head unit, so the button works with its page closed.

The line under the box:

| Line | Why |
|---|---|
| On the whole cluster | shown |
| Off | the box unticked |
| Cluster map: Off | the map is off on the cluster in Maps on cluster |
| Waiting for Cluster renderer | cluster-render is not running or not connected yet |
| Update Cluster renderer | cluster-render cannot host the map from layers in a map layout with its mask along the dials or draw text (needs the fork's 0.11.90, below), or refused the masked host |
| Hidden while BMW navigation guides | BMW's own route guides, so Maps on cluster has taken the map away |
| Waiting for the phone | waze-on-cluster shows no phone map (no stream, a blank or frozen picture, not running) |
| No speed from the car | no speed from Vehicle2 for 2 s |
| BMW font can't be read (...) | none of the font's copies can be read, with each one's reason |
| Waiting: ... | cluster-render has not put the map on the panel yet, in its own words |

## Needs

- **cluster-render 0.11.90**, the fork's test build (Robert's 0.11.0 with a
  host's mask): hosting from layers (`host_layers`), in a map layout
  (`host_layout`) with a place for the turn card (`host_card`), the mask
  that fades the hosted map out along the dials (`host_mask`) and text
  layers (`text`). On a cluster-render without `host_mask` (Robert's own)
  or `host_layout` the map is not put on the panel at all: it would be
  drawn unmasked over BMW's gauges, or stretched.
- **waze-on-cluster 0.20.3** with Maps on cluster, the map on the cluster:
  its map layouts (from 0.18.0) and the turn card's place (from 0.20.0).
- **The `fullview` tool 0.1.0**: a root helper that copies BMW's font
  (`/mnt/dataro/dataro2/hmi/common/font/BMWTARG.ttf`, which an app cannot
  read) to `/dev/shm/fullview/BMWTARG.ttf`, mode 0644.

## How it works

`src/fullview.js` connects to cluster-render as `robertn_fullview` while
the box is ticked and Maps on cluster has the map on the cluster
(`cluster` not 0 in `/var/opt/waze-on-cluster/map.state.conf`).

**The host.** Its layers on the `panel` target host the `map` target
(cluster-render's PROTOCOL.md, "Hosting from layers"): `host('panel',
{ target: 'map', x: 144, y: 76, w: 1632, h: 540, layout:
'robertn_fullview/whole', mask_mode: 1, mask_feather: 52, card_x: 960,
card_top: 140, card_w: 520, card_bottom: 556 })`, over the panel's middle,
the rect Hyperionism's Cockpit+ fitted to the KOMBI4's dials. waze-on-cluster
then draws the map there, at that size (the layout, below), just under the app's text layers on the panel (the host's anchor),
instead of in BMW's window. The host goes once the text layers are shown
and ends before they hide.

**The mask** (`mask_mode` 1, PROTOCOL.md "Hosting another target"; the
curve in `src/mask.js`). cluster-render draws the hosted map with an alpha
that follows the KOMBI4's dial bezels, the top of the panel and the bottom
strip: 1 where the map is whole, falling to 0 over 52 px (`mask_feather`)
towards the dials, where BMW's dial rings and bottom strip show. The KOMBI
draws BMW's gauges and then the panel into the same picture, so the map
itself has to be drawn transparent there: a layer drawn over an opaque map
(the effect layer with a multiplying blend of 0.1.0) only darkens what is
under it and blacked the gauges out. The curve is the one Cockpit+ fitted
on the car (github.com/Hyperionism/idrive7-cockpit-plus,
`native/fullview-patch.js`, GPL-3.0) without its brightness term;
`maskAlpha()` is the same curve in JavaScript, for the safe area, and the
tests run cluster-render's own GLSL to check the two agree.

The host always carries the mask and goes only to a cluster-render whose
hello has `host_mask` (the client library leaves the mask out for any
other, and the app does not host there at all); one that cannot compile
the masked shaders refuses the host, and the app then puts the map back.
So the map is never on the panel unmasked.

**The readouts.** The speed (Vehicle2 `statusCarSpeed2`, as the stock
speedometer reads it: +2.5 % and 1.5 km/h) over the left dial's middle, and
the on-board computer's pages (KombiIF, Efficiencytainment2) over the right
one, where the KOMBI takes BMW's widget away while the map covers the
cluster: text layers in the head unit's BMW font, read at
`/dev/shm/fullview/BMWTARG.ttf` (the fullview tool's copy), then
`/dev/shm/waze-on-cluster/BMWTARG.ttf` (patchd's, on a waze-on-cluster that
makes one), then BMW's own path, again every 10 s while none can be read
(`src/ttf_glyphs.js`). The pages' words are in the display language, in
English where the font lacks its letters. Each font (the digits, the unit,
the pages' words and their values, each with its shadow) is an atlas of
its own characters only; one the font would draw as a box (a glyph read
wrong) is left out, and the log names it, with each font's glyphs and
atlas size. The electric average is BMW's in hundredths of a kWh/100 km.

**When.** On the whole cluster only while every one of these holds; else
every layer is hidden and the host ended, so the map goes back to BMW's
1088x480 window and the stock speed shows, and the line says why:

- the box ticked; Maps on cluster has the map on the cluster;
- cluster-render connected, its hello with `host_layers`, `host_mask` and
  `text`, and the masked host not refused (until its next hello);
- waze-on-cluster shows the phone's map: its status (`state`) `showing`, or
  `starting` (the stream live, its layer waiting for its slot), and not
  `bmw_route` (BMW's own route, which takes the map away: hidden at once).
  Once on the whole cluster the map may be gone for 4 s before the app
  gives up (a host moves waze-on-cluster's layer, which waits a moment), and
  after that it is not back for 5 s. So the speed never sits over BMW's
  gauges with no map under it for long;
- a speed read in the last 2 s (read every 0.5 s, so a car standing still
  counts);
- the BMW font read.

The app stopping or crashing does the same: cluster-render ends a gone
client's hosts and layers.

waze-on-cluster's status is read from `/run/waze-on-cluster/status.json`
(the same line as its control socket's `status` event, written beside it
for readers that do not take the socket, 0644, at most once a second, gone
while it does not run), every second. Its control socket has one owner,
Maps on cluster's page: a second connection is told `busy` and closed, so
this app does not take it.

**The map layout** (waze-on-cluster README.md, "Map layouts"). The app
declares one layout in `package/cluster-map-layouts.json`, which Maps on
cluster's patchd reads while the app is installed:

```json
{ "name": "whole", "w": 1632, "h": 540, "safe": { "w": 716, "h": 416, "x": 458, "y": 66 } }
```

The phone gets it at its next connection and draws its map at 1632x540, the
size of the host's rect, so the map is drawn one to one. `safe` (where the
phone keeps its car arrow and route) is worked out by `mask.safeRect()`:
the largest rectangle, centred between the dials, of panel pixels inside
the host's rect where the mask is 1 and clear of the speed and the pages,
rounded inward to even numbers (`tools/test_mask.js` checks the file
against it). The host names the layout; ending the host puts the map back
in BMW's window as `woc/map`. Neither changes the phone's session: the box
and the BC button turn the map on or off without a reconnect. Until the
phone connects again after the app is installed, Maps on cluster crops the
layout's shape from the whole 1920x720 picture, and its app says **Map
layouts: Applies at next phone connection**.

**The turn card.** The host gives Maps on cluster's turn card a place
(PROTOCOL.md "The host's turn card"): centred at x 960, its top at y 140 or
its bottom at y 556, at most 520 px wide, inside the part the mask leaves
whole. Maps on cluster's **Turn card** setting picks the top or the bottom,
or none.

## Files

- `/var/opt/public/oap/oap_<uid>/data/fullview.json`: the box,
  `{"on": true|false}` (none: on).
- `/var/opt/public/oap/oap_<uid>/data/bc_widget.json`: the page last
  turned to.

## Building and testing

```sh
node apps/robertn_fullview/tools/build.js         # the source package (and the locales, the RHMI texts)
node release/release.js build robertn_fullview    # as the release builds it
node apps/robertn_fullview/tools/test.js          # every test (CI runs it)
node apps/robertn_fullview/tools/make_icon.js     # the tile icon
```

The tests drive `fullview.js` with a fake cluster-render, Vehicle2 and
files, and the pages' fonts in every language on a TrueType font of the
machine when it has one (`test_fullview.js`), the on-board computer's pages
and the BC button (`test_bc_widget.js`), the mask's curve against
cluster-render's own, the safe area and the layout file through Maps on
cluster's own check (`test_mask.js`), the app itself against a fake SDK, a
fake patchd it must leave alone and its page (`test_page.js`), the
languages (`test_i18n.js`) and the package (`test_package.js`).

## License

GPL-3.0-or-later. `src/cluster_render_client.js` (MPL-2.0) and
`src/cluster_render_text.js` are cluster-render's own, copied unmodified.
