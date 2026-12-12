# SPDX-License-Identifier: GPL-3.0-or-later
"""psdzdata -> coding-db/ (layouts with names, keys, modules, simple list, index)."""
import datetime
import gzip
import itertools
import json
import os
import shutil
from concurrent.futures import ThreadPoolExecutor

from . import catalog_check as C
from . import layout as L
from . import names as N

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _write_json(path, obj, mode=0o644):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def rename(built, names_dir, log=print):
    """The names pass over layouts built earlier, which are never parsed again: each one whose CAFD has a names pack
    gets its names again and is rewritten only when they change. `built`: (cafd id, layout file) pairs."""
    renamed = 0
    for cid, items in itertools.groupby(sorted(built), key=lambda x: x[0]):
        p = os.path.join(names_dir, "untrimmed", cid + ".tsv.gz")
        if not os.path.exists(p):
            continue
        pack = N.load_pack(p)
        for _cid, target in items:
            with gzip.open(target, "rt", encoding="utf-8") as f:
                lay = json.load(f)
            before = json.dumps(lay, separators=(",", ":"))
            N.apply(lay, pack)
            after = json.dumps(lay, separators=(",", ":"))
            if after == before:
                continue
            with gzip.open(target + ".tmp", "wt", encoding="utf-8") as f:
                f.write(after)
            os.replace(target + ".tmp", target)
            renamed += 1
    log("%d built layouts renamed" % renamed)
    return renamed


def build(psdz, cafd_dir, names_dir, out_dir, workers=8, log=print, catalog=None):
    catalog = catalog or os.path.join(HERE, "catalog.json")
    with open(catalog, encoding="utf-8") as f:
        problems = C.validate(json.load(f))
    if problems:   # before any CAFD is parsed
        raise ValueError("%s is not a valid simple list: %s" % (catalog, "; ".join(problems)))
    os.makedirs(os.path.join(out_dir, "cafd"), exist_ok=True)
    todo, done, built = [], 0, []
    for name in sorted(os.listdir(cafd_dir)):
        parsed = L.parse_cafd_name(name)
        if not parsed:
            continue
        target = os.path.join(out_dir, "cafd", parsed[0], parsed[1] + ".json.gz")
        if os.path.exists(target):
            done += 1
            built.append((parsed[0], target))
        else:
            todo.append((name, parsed, target))
    log("%d CAFD versions already built, %d to build" % (done, len(todo)))
    packs = {}

    def pack_for(cid):
        if not names_dir:
            return None
        if cid not in packs:
            p = os.path.join(names_dir, "untrimmed", cid + ".tsv.gz")
            packs[cid] = N.load_pack(p) if os.path.exists(p) else None
        return packs[cid]

    def one(item):
        name, (cid, _ver), target = item
        try:
            lay = L.parse_cafd_xml(psdz.decrypt_cafd(os.path.join(cafd_dir, name)), name)
        except Exception as e:  # noqa: BLE001 - reported in the index
            return name, None, str(e)
        return name, (lay, target, cid), None

    failed, named = [], 0
    with ThreadPoolExecutor(max_workers=max(1, workers)) as ex:
        for i, (name, res, err) in enumerate(ex.map(one, todo), 1):
            if err:
                failed.append(name)
                log("failed %s: %s" % (name, err))
                continue
            lay, target, cid = res
            pack = pack_for(cid)
            if pack:
                named += N.apply(lay, pack)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with gzip.open(target + ".tmp", "wt", encoding="utf-8") as f:
                json.dump(lay, f, separators=(",", ":"))
            os.replace(target + ".tmp", target)
            if i % 250 == 0:
                log("%d/%d" % (i, len(todo)))
    renamed = rename(built, names_dir, log) if names_dir else 0
    ncd, l3 = psdz.all_keys("ncd"), psdz.all_keys("l3")
    keys = {b: {"ncd": ncd.get(b), "l3": l3.get(b)} for b in sorted(set(ncd) | set(l3))}
    _write_json(os.path.join(out_dir, "keys.json"), keys, 0o600)
    static = json.load(open(os.path.join(HERE, "ecus_static.json"), encoding="utf-8"))
    _write_json(os.path.join(out_dir, "ecus.json"), {
        "addresses": static,
        "cafd_ecu": N.load_ecu_names(os.path.join(names_dir, "names")) if names_dir else {}})
    shutil.copyfile(catalog, os.path.join(out_dir, "catalog.json"))
    index = {"built_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
             "cafd_files": done + len(todo) - len(failed), "named_fields": named, "renamed_layouts": renamed,
             "keys": {"ncd": len(ncd), "l3": len(l3)}, "failed": failed}
    _write_json(os.path.join(out_dir, "index.json"), index)
    return index
