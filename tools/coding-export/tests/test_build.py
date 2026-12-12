# SPDX-License-Identifier: GPL-3.0-or-later
import gzip
import json
import os
import stat
import tempfile
import unittest

from coding_export import build
from tests.test_layout import XML


class FakePsdz:
    def __init__(self):
        self.decrypted = []

    def decrypt_cafd(self, path):
        self.decrypted.append(os.path.basename(path))
        if path.endswith("999_999_999"):
            raise RuntimeError("bad CMS")
        return XML

    def all_keys(self, kind):
        return {"00005F9E": {"btld": "00005F9E", "kind": kind, "digest": "sha256", "test_key": False,
                             "public_exponent": 3, "modulus_hex": "ab", "private_exponent_hex": "cd"}}


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.cafd = os.path.join(self.tmp, "cafd")
        os.makedirs(self.cafd)
        for n in ("cafd_00007083.caf.032_142_002", "cafd_00007083.caf.999_999_999", "README.txt"):
            open(os.path.join(self.cafd, n), "wb").close()
        self.out = os.path.join(self.tmp, "db")

    def test_build_writes_the_database(self):
        psdz = FakePsdz()
        index = build.build(psdz, self.cafd, None, self.out, workers=2, log=lambda *_: None)
        lay = json.loads(gzip.open(os.path.join(self.out, "cafd", "00007083", "032_142_002.json.gz")).read())
        self.assertEqual(lay["datagroups"][0]["did"], "3070")
        self.assertEqual(index["cafd_files"], 1)
        self.assertEqual(index["failed"], ["cafd_00007083.caf.999_999_999"])
        keys = json.load(open(os.path.join(self.out, "keys.json")))
        self.assertEqual(set(keys["00005F9E"]), {"ncd", "l3"})
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(os.stat(os.path.join(self.out, "keys.json")).st_mode), 0o600)
        ecus = json.load(open(os.path.join(self.out, "ecus.json")))
        self.assertEqual(ecus["addresses"]["40"], "BDC_BODY3")
        self.assertEqual(json.load(open(os.path.join(self.out, "catalog.json")))["schema"], 2)

    def test_an_invalid_catalog_stops_the_build_before_any_cafd(self):
        bad = os.path.join(self.tmp, "catalog.json")
        with open(bad, "w", encoding="utf-8") as f:
            json.dump({"schema": 2, "entries": [{"id": "x", "title": "X", "module": "BDC_BODY", "param": "P", "options": []}]}, f)
        psdz = FakePsdz()
        with self.assertRaises(ValueError) as e:
            build.build(psdz, self.cafd, None, self.out, workers=1, log=lambda *_: None, catalog=bad)
        self.assertIn("x: no category", str(e.exception))
        self.assertEqual(psdz.decrypted, [])
        self.assertFalse(os.path.exists(os.path.join(self.out, "catalog.json")))

    def test_build_is_incremental(self):
        build.build(FakePsdz(), self.cafd, None, self.out, workers=1, log=lambda *_: None)
        again = FakePsdz()
        build.build(again, self.cafd, None, self.out, workers=1, log=lambda *_: None)
        self.assertEqual(again.decrypted, ["cafd_00007083.caf.999_999_999"])

    def test_names_pass_renames_built_layouts(self):
        """F7: a build names its already-built layouts again, and rewrites only the ones that change."""
        build.build(FakePsdz(), self.cafd, None, self.out, workers=1, log=lambda *_: None)
        target = os.path.join(self.out, "cafd", "00007083", "032_142_002.json.gz")
        self.assertIsNone(json.loads(gzip.open(target).read())["datagroups"][0]["group"])
        names_dir = os.path.join(self.tmp, "names-cache")
        os.makedirs(os.path.join(names_dir, "untrimmed"))
        os.makedirs(os.path.join(names_dir, "names"))
        with gzip.open(os.path.join(names_dir, "untrimmed", "00007083.tsv.gz"), "wt", encoding="utf-8") as f:
            f.write("# kind\taddress\tlayout_hash\tstart\tend\tmask\tvalue_hex\tname\nG\t3070\t*\t\t\t\t\tLceConfiguration\n")
        with open(os.path.join(names_dir, "names", "BDC_BODY3.tsv"), "w", encoding="utf-8") as f:
            f.write("# cafd_id  address  start  end  mask  value_hex  name  comment\n00007083\t3070\t\t\t\t\tLceConfiguration\t\n")
        again = FakePsdz()
        index = build.build(again, self.cafd, names_dir, self.out, workers=1, log=lambda *_: None)
        self.assertEqual(again.decrypted, ["cafd_00007083.caf.999_999_999"])
        self.assertEqual(json.loads(gzip.open(target).read())["datagroups"][0]["group"], "LceConfiguration")
        self.assertEqual(index["renamed_layouts"], 1)
        self.assertEqual(json.load(open(os.path.join(self.out, "ecus.json")))["cafd_ecu"], {"00007083": "BDC_BODY3"})
        stamp = os.stat(target).st_mtime_ns
        third = build.build(FakePsdz(), self.cafd, names_dir, self.out, workers=1, log=lambda *_: None)
        self.assertEqual(third["renamed_layouts"], 0)
        self.assertEqual(os.stat(target).st_mtime_ns, stamp)


if __name__ == "__main__":
    unittest.main()
