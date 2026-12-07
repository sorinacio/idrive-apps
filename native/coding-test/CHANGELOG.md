# Changelog

## Unreleased

## 0.1.2

- The write test now attempts the coding directly (2E 30 70) with no access key, so the log shows the module's refusal (7F 2E 33, authorization required) and a read-back proving nothing changed -- the clearest evidence that coding needs authorization. The 27 seed request is no longer run before the write; it stays as the read-only `probe`.

## 0.1.1

- Before a coding write, request the BDC's security-access seed (27 01) and show it; the seed-to-key step (computeKey) is a stub that is NOT implemented, so the write stops there and nothing is coded. Add a read-only `probe` action that requests the seed and shows its length.

## 0.1.0

First version: for the Coding test app, reads the BDC's datagroup 3070 and tries one coding of the comfort turn signal's flashes (3 or 5) without any security access, showing every request and answer.

