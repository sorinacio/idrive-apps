# SPDX-License-Identifier: GPL-3.0-or-later
"""OpenCAFDMap's name files (public, no account): definitions/untrimmed/<ID>.tsv.gz and names/*.tsv."""
import json
import os
import urllib.error
import urllib.request

from .layout import parse_cafd_name

RAW = "https://raw.githubusercontent.com/Inspelning/OpenCAFDMap/main/"
API = "https://api.github.com/repos/Inspelning/OpenCAFDMap/contents/names"
HEADERS = {"User-Agent": "coding-export"}


def _get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=30) as r:
        return r.read()


def fetch(cafd_dir, out_dir, log=print):
    ids = sorted({p[0] for p in (parse_cafd_name(n) for n in os.listdir(cafd_dir)) if p})
    os.makedirs(os.path.join(out_dir, "untrimmed"), exist_ok=True)
    os.makedirs(os.path.join(out_dir, "names"), exist_ok=True)
    got = {"untrimmed": 0, "names": 0}
    for cid in ids:
        path = os.path.join(out_dir, "untrimmed", cid + ".tsv.gz")
        if os.path.exists(path):
            got["untrimmed"] += 1
            continue
        try:
            data = _get(RAW + "definitions/untrimmed/%s.tsv.gz" % cid)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                continue
            raise
        with open(path, "wb") as f:
            f.write(data)
        got["untrimmed"] += 1
    for item in json.loads(_get(API)):
        if item.get("type") == "file" and item["name"].endswith(".tsv"):
            with open(os.path.join(out_dir, "names", item["name"]), "wb") as f:
                f.write(_get(RAW + "names/" + item["name"]))
            got["names"] += 1
    log("names: %d CAFD packs, %d module files" % (got["untrimmed"], got["names"]))
    return got
