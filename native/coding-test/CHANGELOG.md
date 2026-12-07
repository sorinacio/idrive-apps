# Changelog

## Unreleased

## 0.1.1

- Before a coding write, request the BDC's security-access seed (27 01) and show it; the seed-to-key step (computeKey) is a stub that is NOT implemented, so the write stops there and nothing is coded. Add a read-only `probe` action that requests the seed and shows its length.

## 0.1.0

First version: for the Coding test app, reads the BDC's datagroup 3070 and tries one coding of the comfort turn signal's flashes (3 or 5) without any security access, showing every request and answer.

