# SPDX-License-Identifier: GPL-3.0-or-later
"""The simple list (catalog.json, schema 2) against every layout of the database.

An entry is pinned to one layout (cafd, did, hash, start, end, mask; options by value) or names a BMW (FDL) parameter
(param; an option with an FDL value label `fdl` only by that label, one without by its `hex`), as native/coding/view.js
resolves it on the car. The check reads the layouts (cafd/) and ecus.json only: never keys.json, and it prints no key."""
import collections
import gzip
import json
import os
import re

SCHEMA = 2
_HEX = re.compile(r"^[0-9A-Fa-f]+$")


def _shift(mask):
    s = 0
    while s < 8 and not (mask >> s) & 1:
        s += 1
    return s


def width(f):
    return 2 if f["start"] == f["end"] else (f["end"] - f["start"] + 1) * 2


def fitting(f, hx):
    """The value as the field holds it (upper case, the field's width, under its mask), or None."""
    if not isinstance(hx, str) or not _HEX.match(hx) or len(hx) != width(f):
        return None
    if f["start"] == f["end"]:
        v = int(hx, 16) << _shift(f["mask"])
        if v > 0xFF or v & ~f["mask"] & 0xFF:
            return None
    return hx.upper()


def option_hex(f, opt):
    """An option's value on a field, if it fits: with `fdl`, the one value labelled so, or None (never its `hex`);
    without `fdl`, its `hex`."""
    if opt.get("fdl") is None:
        return fitting(f, opt.get("hex"))
    by_label = [v for v in f["values"] if v.get("label") == opt["fdl"]]
    return fitting(f, by_label[0]["hex"]) if len(by_label) == 1 else None


def where(did, f):
    return "%s %d-%d/%02X" % (did, f["start"], f["end"], f["mask"])


def named_fields(lay, param):
    """(did, field) of every field named `param` in the layout's USER datagroups."""
    return [(dg["did"], f) for dg in lay["datagroups"] if dg["cls"] == "USER" for f in dg["fields"] if f.get("name") == param]


def resolve_options(entry, f):
    out, seen = [], set()
    for o in entry.get("options", []):
        hx = option_hex(f, o)
        if hx and hx not in seen:
            seen.add(hx)
            out.append((hx, o.get("label")))
    return out


def resolve(entry, layouts):
    """A name entry on one module's layouts, as the service resolves it: status ok, missing, conflict or few."""
    found = [(did, f) for lay in layouts for did, f in named_fields(lay, entry["param"])]
    if not found:
        return {"status": "missing"}
    if len(found) > 1:
        return {"status": "conflict", "fields": [where(d, f) for d, f in found]}
    did, f = found[0]
    options = resolve_options(entry, f)
    return {"status": "ok" if len(options) >= 2 else "few", "did": did, "field": f, "options": options}


def pinned_matches(entry, lay):
    if lay.get("id") != entry.get("cafd"):
        return False
    return any(dg["cls"] == "USER" and dg["did"] == entry["did"] and dg["hash"] == entry["hash"] and
               any(f["start"] == entry["start"] and f["end"] == entry["end"] and f["mask"] == entry["mask"] for f in dg["fields"])
               for dg in lay["datagroups"])


def check(entries, layouts):
    """Each entry over every layout (one pass over `layouts`, an iterable of layout dicts). A name entry counts the
    layouts and CAFDs that have its param, the layouts with more than one field of that name (conflicts), and per CAFD
    the options that do not resolve where the name is on one field."""
    res = []
    for e in entries:
        if "param" in e:
            res.append({"entry": e, "form": "name", "layouts": 0, "cafds": collections.Counter(), "single": collections.Counter(),
                        "conflicts": [], "unresolved": collections.defaultdict(collections.Counter), "few": 0})
        else:
            res.append({"entry": e, "form": "pinned", "versions": 0, "matching": []})
    for lay in layouts:
        by_name = collections.defaultdict(list)
        for dg in lay["datagroups"]:
            if dg["cls"] == "USER":
                for f in dg["fields"]:
                    if f.get("name"):
                        by_name[f["name"]].append((dg["did"], f))
        cid = lay["id"]
        for r in res:
            e = r["entry"]
            if r["form"] == "pinned":
                if cid == e.get("cafd"):
                    r["versions"] += 1
                    if pinned_matches(e, lay):
                        r["matching"].append(lay["version"])
                continue
            found = by_name.get(e["param"], [])
            if not found:
                continue
            r["layouts"] += 1
            r["cafds"][cid] += 1
            if len(found) > 1:
                r["conflicts"].append((cid, lay["version"], [where(d, f) for d, f in found]))
                continue
            r["single"][cid] += 1
            f = found[0][1]
            for o in e.get("options", []):
                if not option_hex(f, o):
                    r["unresolved"][cid][o.get("label")] += 1
            if len(resolve_options(e, f)) < 2:
                r["few"] += 1
    for r in res:
        if r["form"] == "name":
            r["found"] = r["layouts"] > 0
            r["cafds"], r["single"] = dict(r["cafds"]), dict(r["single"])
            r["unresolved"] = {c: dict(v) for c, v in r["unresolved"].items()}
    return res


def _cafd(cid, cafd_ecu):
    return cid + (" (%s)" % cafd_ecu[cid] if cafd_ecu.get(cid) else "")


def _s(n, one="", more="s"):
    return one if n == 1 else more


def report(results, cafd_ecu=None):
    cafd_ecu = cafd_ecu or {}
    lines = []
    for r in results:
        e = r["entry"]
        if r["form"] == "pinned":
            lines.append("%s: pinned to %s %s hash %s: matches %d of %d versions%s" % (
                e["id"], e["cafd"], where(e["did"], e), e["hash"], len(r["matching"]), r["versions"],
                " (%s)" % ", ".join(r["matching"]) if r["matching"] else ""))
            continue
        if not r["found"]:
            lines.append("%s: %s found nowhere (module %s)" % (e["id"], e["param"], e.get("module")))
            continue
        cafds = sorted(r["cafds"].items())
        lines.append("%s: %s found in %d layout%s of %d CAFD%s: %s" % (
            e["id"], e["param"], r["layouts"], _s(r["layouts"]), len(cafds), _s(len(cafds)),
            ", ".join("%s x%d" % (_cafd(c, cafd_ecu), n) for c, n in cafds)))
        for cid, ver, fields in r["conflicts"]:
            lines.append("  conflict: %s %s has %d fields named %s: %s" % (cid, ver, len(fields), e["param"], ", ".join(fields)))
        for cid in sorted(r["unresolved"]):
            for label, n in sorted(r["unresolved"][cid].items(), key=lambda x: str(x[0])):
                lines.append("  %s: option '%s' does not resolve in %d of %d layouts" % (cid, label, n, r["single"].get(cid, 0)))
        if r["few"]:
            lines.append("  fewer than 2 options in %d layout%s: the entry is skipped there" % (r["few"], _s(r["few"])))
        if not r["conflicts"] and not r["unresolved"]:
            lines.append("  no conflict; every option resolves")
    return lines


def validate(catalog):
    """The problems of a catalog's form (an empty list: none)."""
    if not isinstance(catalog, dict) or not isinstance(catalog.get("entries"), list):
        return ["the catalog is not an object with schema and entries"]
    if catalog.get("schema") != SCHEMA:
        return ["schema is %s, not %d" % (catalog.get("schema"), SCHEMA)]
    problems, ids = [], set()

    def text(e, k, need=True):
        if k not in e:
            if need:
                problems.append("%s: no %s" % (e.get("id"), k))
        elif not isinstance(e[k], str) or not e[k]:
            problems.append("%s: %s is not a text" % (e.get("id"), k))

    for i, e in enumerate(catalog["entries"]):
        if not isinstance(e, dict):
            problems.append("entry %d is not an object" % (i + 1))
            continue
        eid = e.get("id")
        if eid in ids:
            problems.append("%s: the id is used twice" % eid)
        ids.add(eid)
        for k in ("id", "title", "module"):
            text(e, k)
        for k in ("note", "safety"):
            text(e, k, False)
        if "tested" in e and not isinstance(e["tested"], bool):
            problems.append("%s: tested is not true or false" % eid)
        opts = e.get("options")
        if not isinstance(opts, list) or len(opts) < 2:
            problems.append("%s: fewer than 2 options" % eid)
            opts = opts if isinstance(opts, list) else []
        if "param" in e:
            for k in ("param", "category"):
                text(e, k)
            for k in ("cafd", "did", "hash", "start", "end", "mask"):
                if k in e:
                    problems.append("%s: has both param and %s" % (eid, k))
            for n, o in enumerate(opts, 1):
                if not isinstance(o, dict) or not isinstance(o.get("label"), str):
                    problems.append("%s: option %d has no label" % (eid, n))
                    continue
                if "fdl" not in o and "hex" not in o:
                    problems.append("%s: option %d has neither fdl nor hex" % (eid, n))
                if "fdl" in o and (not isinstance(o["fdl"], str) or not o["fdl"]):
                    problems.append("%s: option %d fdl is not a text" % (eid, n))
                if "hex" in o and (not isinstance(o["hex"], str) or not _HEX.match(o["hex"]) or len(o["hex"]) % 2):
                    problems.append("%s: option %d hex %s is not whole bytes of hex" % (eid, n, o["hex"]))
        else:
            for k in ("cafd", "did", "hash"):
                text(e, k)
            text(e, "category", False)
            for k in ("start", "end", "mask"):
                if k not in e:
                    problems.append("%s: no %s" % (eid, k))
                elif not isinstance(e[k], int) or isinstance(e[k], bool):
                    problems.append("%s: %s is not a number" % (eid, k))
            for n, o in enumerate(opts, 1):
                if not isinstance(o, dict) or not isinstance(o.get("label"), str) or \
                        not isinstance(o.get("value"), int) or isinstance(o.get("value"), bool) or o["value"] < 0:
                    problems.append("%s: option %d value or label is missing or wrong" % (eid, n))
    return problems


def layouts_of(db):
    """Every layout in the database, one at a time."""
    root = os.path.join(db, "cafd")
    for cid in sorted(os.listdir(root)):
        for name in sorted(os.listdir(os.path.join(root, cid))):
            if name.endswith(".json.gz"):
                with gzip.open(os.path.join(root, cid, name), "rt", encoding="utf-8") as f:
                    yield json.load(f)


def main(db, catalog_path, out=print):
    """Prints the report; 1 when the catalog is malformed or a name entry is found nowhere, else 0."""
    with open(catalog_path, encoding="utf-8") as f:
        catalog = json.load(f)
    problems = validate(catalog)
    if problems:
        for p in problems:
            out("invalid: " + p)
        out("%d problem%s in %s: fix them first" % (len(problems), _s(len(problems)), catalog_path))
        return 1
    cafd_ecu = {}
    ecus = os.path.join(db, "ecus.json")
    if os.path.exists(ecus):
        with open(ecus, encoding="utf-8") as f:
            cafd_ecu = json.load(f).get("cafd_ecu", {})
    count = [0]

    def counted():
        for lay in layouts_of(db):
            count[0] += 1
            yield lay
    results = check(catalog["entries"], counted())
    for line in report(results, cafd_ecu):
        out(line)
    nowhere = [r["entry"]["id"] for r in results if r["form"] == "name" and not r["found"]]
    out("%d entries checked against %d layouts in %s; %d name entr%s found nowhere" % (
        len(results), count[0], db, len(nowhere), _s(len(nowhere), "y", "ies")))
    return 1 if nowhere else 0
