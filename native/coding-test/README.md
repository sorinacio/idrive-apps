# coding-test

One coding attempt on the BDC, done in the open, for the **Coding test**
app: the comfort turn signal's number of flashes (BDC_BODY3, CAFD 7083,
datagroup 0x3070, byte 14, mask 0x03: 1 = 3 flashes, 2 = 5; the position
from the community's OpenCAFDMap names, CC0).

It writes the datagroup the way a coding tool writes it, but **without any
security access**: a BDC that asks for one refuses the write
(`7F 2E 33`, security access denied) and keeps its coding. That answer is
the point: it shows what an independent tool on the head unit can and
cannot do.

What it sends to the BDC (0x40), through IterioDev's `hmictl serve` (the
head unit's diagnostic gateway, TASU), and nothing else:

| Action | Requests |
|---|---|
| Read | `22 30 70` |
| 5 flashes | `22 30 70`; when byte 14 holds 1: `10 03`, `2E 30 70 <the block, byte 14 = 2>`, `22 30 70`, `10 01` |
| 3 flashes | the same back to 1, when byte 14 holds another value |

The app writes `read`, `write5` or `write3` to `/dev/shm/coding-test/request`;
the service answers in `/dev/shm/coding-test/status.json` (`busy`, `action`,
`lines`, `block`, `value`) and keeps each run in `/var/opt/coding-test/log/`.

Needs the iteriodev-comfort tool (`/var/opt/iteriodev-comfort/current/hmictl`).

Test: `node native/coding-test/test/coding_test_test.js`.
