# Changelog

## Unreleased

## 0.1.3

- The scan finds every module: one functional request (22 F1 50 to 0xDF) is answered by all of them within about a second, and only those, plus the addresses known from earlier scans and the database, are read. The head unit's diagnostic tunnel takes one request at a time and drops the others while a request to an absent address waits (about 3.3 s), so the old sweep with 300 ms per address found 2 to 4 of the car's 32 modules.
- A request ends as soon as the tunnel reports that nobody answered, and an answer must repeat the DID or routine asked, so a late answer to an earlier request is never taken for another's.
- A module that gives no VIN of its own (the ACSM) gets its baseline with the car's VIN, read from the BDC first.

## 0.1.2

- RSA signatures on the head unit's node 8 (no BigInt) go through OpenSSL: about 5 ms instead of 4 s for a 1024-bit key (29 s at 2048 bits), so the L3 key follows its seed well inside the diagnostic session's time. A self-test against the old code decides at the first signature; the old code answers when OpenSSL fails.

## 0.1.1

- The simple list finds a coding by its BMW (FDL) name in any CAFD version of the module; an option with an FDL value name resolves only by that name. A name on two fields, or fewer than two options, skips the entry and the view's log says why. Features carry their category, whether they were tried on a car, and a safety note.

## 0.1.0

- First version: the Coding app's service: finds the car's modules, backs up their coding, codes them and restores them from backups.

