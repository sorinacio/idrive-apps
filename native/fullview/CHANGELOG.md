# Changelog

## Unreleased

First version: at every start of the head unit, BMW's font is copied to `/dev/shm/fullview/BMWTARG.ttf` for the FullView app, and `panel_yield_slots = 0x202` and `panel_yield_ms = 1500` go into cluster-render's local conf unless it sets them already, so the map on the whole cluster steps aside while the steering wheel's phone and media lists show (from the next head-unit start). Removing the tool takes exactly those lines out again.
