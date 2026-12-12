# SPDX-License-Identifier: GPL-3.0-or-later
"""OpenCAFDMap's BMW names (definitions/untrimmed/<CAFD>.tsv.gz), attached by (address, layout hash)."""
import glob
import gzip
import os
import re

from .layout import norm_mask


def load_pack(path):
    pack = {}
    with gzip.open(path, "rt", encoding="utf-8") as f:
        for line in f:
            if not line.strip() or line.startswith("#"):
                continue
            kind, addr, h, start, end, mask, hx, name = (line.rstrip("\n").split("\t") + [""] * 8)[:8]
            g = pack.setdefault((addr.upper(), h), {"G": None, "F": {}, "V": {}})
            if kind == "G":
                g["G"] = name
            elif kind == "F":
                g["F"][(int(start), int(end), norm_mask(mask))] = name
            elif kind == "V":
                g["V"][(int(start), int(end), norm_mask(mask), hx.upper())] = name
    return pack


def apply(layout, pack):
    """Names one layout: a group by its layout hash, else by OpenCAFDMap's `*` row (any layout at that address);
    fields and values only by the exact layout hash, never by position."""
    named = 0
    for dg in layout["datagroups"]:
        g = pack.get((dg["did"], dg["hash"]))
        star = pack.get((dg["did"], "*"))
        if g or star:
            dg["group"] = (g and g["G"]) or (star and star["G"]) or None
        if not g:
            continue
        for f in dg["fields"]:
            key = (f["start"], f["end"], format(f["mask"], "08b") + "b")
            f["name"] = g["F"].get(key)
            named += f["name"] is not None
            have = {v["hex"] for v in f["values"]}
            for v in f["values"]:
                v["label"] = g["V"].get(key + (v["hex"],))
            for (st, en, mk, hx), label in sorted(g["V"].items()):
                if (st, en, mk) == key and hx not in have:
                    f["values"].append({"hex": hx, "label": label})
    return named


_CAFD_ID = re.compile(r"^[0-9A-Fa-f]{8}$")


def _columns(line):
    """The column names in a header line: tab separated, or OpenCAFDMap's comment (`# cafd_id  address  ...`)."""
    text = line.lstrip("#").strip()
    return [c.strip() for c in text.split("\t")] if "\t" in text else text.split()


def load_ecu_names(names_dir):
    """CAFD id -> module, from OpenCAFDMap's names/<module>.tsv. The `#` lines are skipped; the column line among them
    (`# cafd_id  address  ...`) says which column holds the id, else it is column 0. Only 8-hex-digit ids count."""
    out = {}
    for path in sorted(glob.glob(os.path.join(names_dir, "*.tsv"))):
        ecu = os.path.splitext(os.path.basename(path))[0]
        if ecu.startswith("legacy_"):
            continue
        col = None
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line.startswith("#") or col is None and "cafd_id" in _columns(line):
                    cols = _columns(line)
                    if col is None and "cafd_id" in cols:
                        col = cols.index("cafd_id")
                    continue
                cells = line.rstrip("\r\n").split("\t")
                i = col or 0
                cid = cells[i].strip() if len(cells) > i else ""
                if _CAFD_ID.match(cid):
                    out.setdefault(cid.upper(), ecu)
    return out
