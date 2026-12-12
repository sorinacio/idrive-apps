# SPDX-License-Identifier: GPL-3.0-or-later
"""python -m coding_export build|fetch-names|push|pull-backups|catalog-check"""
import argparse
import json
import os
import sys

from . import build as B, catalog_check as C, fetch_names as F, remote as R


def main(argv=None):
    ap = argparse.ArgumentParser(prog="coding_export")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--psdzdata", default=r"E:\psdzdata")
    b.add_argument("--resource-jar", default=r"C:\EC-Apps\ESG\E-Sys\lib\PsdZ\resource.jar")
    b.add_argument("--names", default="names-cache")
    b.add_argument("--out", default="coding-db")
    b.add_argument("--workers", type=int, default=8)
    f = sub.add_parser("fetch-names")
    f.add_argument("--psdzdata", default=r"E:\psdzdata")
    f.add_argument("--out", default="names-cache")
    for name in ("push", "pull-backups"):
        p = sub.add_parser(name)
        p.add_argument("--host", default="192.168.0.169")
        p.add_argument("--port", type=int, default=2222)
        p.add_argument("--key", default=os.path.expanduser("~/.ssh/mgu_root_key"))
        p.add_argument("--db" if name == "push" else "--out", default="coding-db" if name == "push" else "coding-backups")
        p.add_argument("--ssh-opt", action="append", default=[], metavar="OPTION",
                       help="an ssh -o option, e.g. UserKnownHostsFile=<file> (repeatable; CODING_SSH_OPTS adds raw ssh arguments)")
    c = sub.add_parser("catalog-check", help="each simple-list entry against every layout of the database (reads no keys)")
    c.add_argument("--db", default="coding-db")
    c.add_argument("--catalog", default=os.path.join(B.HERE, "catalog.json"))
    a = ap.parse_args(argv)
    if a.cmd == "catalog-check":
        if hasattr(sys.stdout, "reconfigure"):
            sys.stdout.reconfigure(errors="replace")
        return C.main(a.db, a.catalog)
    if a.cmd == "build":
        from .psdz_bulk import Psdz, find_openssl
        psdz = Psdz(a.psdzdata, a.resource_jar, find_openssl())
        try:
            index = B.build(psdz, os.path.join(a.psdzdata, "swe", "cafd"),
                            a.names if os.path.isdir(a.names) else None, a.out, a.workers)
        finally:
            psdz.close()
        print(json.dumps(index, indent=1))
    elif a.cmd == "fetch-names":
        F.fetch(os.path.join(a.psdzdata, "swe", "cafd"), a.out)
    elif a.cmd == "push":
        print(R.push(a.db, a.host, a.port, a.key, a.ssh_opt))
    else:
        print("%d backup files -> %s" % (R.pull_backups(a.out, a.host, a.port, a.key, a.ssh_opt), a.out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
