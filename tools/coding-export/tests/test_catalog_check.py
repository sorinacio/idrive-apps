# SPDX-License-Identifier: GPL-3.0-or-later
"""catalog-check: each simple-list entry against every layout of the database."""
import builtins
import copy
import gzip
import io
import json
import os
import tempfile
import unittest
from unittest import mock

from coding_export import catalog_check as C
from coding_export import __main__ as M


def field(start, end, mask, name, values):
    return {"start": start, "end": end, "mask": mask, "name": name, "values": [{"hex": h, "label": l} for h, l in values]}


def layout(cid, ver, did="3510", fields=None, h="hash1", cls="USER"):
    return {"cafd": "cafd_%s.caf.%s" % (cid.lower(), ver), "id": cid, "version": ver, "datagroups": [
        {"did": did, "cls": cls, "name": ".", "length": 48, "hash": h, "group": None, "fields": fields or []},
        {"did": "3517", "cls": "SYSTEM", "name": "CAF_ID", "length": 8, "hash": "x", "group": None, "fields": []}]}


ONOFF = [["00", "nicht_aktiv"], ["01", "aktiv"]]
CC = field(11, 11, 0x20, "FH_KOMFORTSCHLIESSUNG_FB", ONOFF)
LAYOUTS = [
    layout("000044ED", "008_034_241", fields=[CC, field(11, 11, 0x40, "FH_KOMFORTSCHLIESSUNG_TAGE", ONOFF)], h="226c"),
    layout("000044ED", "008_034_250", fields=[field(12, 12, 0x20, "FH_KOMFORTSCHLIESSUNG_FB", [["00", "nicht_aktiv"], ["01", None]])], h="9a52"),
    layout("000044ED", "008_034_260", fields=[CC, field(13, 13, 0x01, "FH_KOMFORTSCHLIESSUNG_FB", ONOFF)], h="77aa"),
    layout("00004694", "016_059_004", did="3000", fields=[field(0, 0, 0x01, "FH_KOMFORTSCHLIESSUNG_FB", ONOFF)], h="bb"),
    layout("00004694", "016_059_005", did="3000", fields=[field(0, 0, 0x01, "OTHER", ONOFF)], h="bb"),
    layout("00009999", "001_000_000", did="3999", cls="SYSTEM", fields=[field(0, 0, 0xff, "FH_KOMFORTSCHLIESSUNG_FB", ONOFF)]),
]
NAMED = {"id": "cc", "title": "Comfort close", "category": "Comfort", "module": "BDC_BODY", "param": "FH_KOMFORTSCHLIESSUNG_FB",
         "options": [{"label": "Off", "fdl": "nicht_aktiv"}, {"label": "On", "fdl": "aktiv"}]}
PINNED = {"id": "cc_pinned", "title": "Comfort close", "module": "BDC_BODY3", "cafd": "000044ED", "did": "3510", "hash": "226c",
          "start": 11, "end": 11, "mask": 32, "options": [{"value": 0, "label": "Off"}, {"value": 1, "label": "On"}]}


class ResolveTest(unittest.TestCase):
    def test_option_with_fdl_by_that_label_only_without_by_hex_that_fits(self):
        f = field(14, 14, 0x03, "PIA", [["01", None], ["00", "Einfachblinken"], ["02", "Fuenffachblinken"]])
        self.assertEqual(C.option_hex(f, {"label": "1", "fdl": "Einfachblinken", "hex": "02"}), "00")
        self.assertIsNone(C.option_hex(f, {"label": "3", "fdl": "Dreifachblinken", "hex": "01"}))   # never its hex
        self.assertIsNone(C.option_hex(f, {"label": "3", "fdl": "Dreifachblinken"}))
        self.assertEqual(C.option_hex(f, {"label": "3", "hex": "01"}), "01")
        self.assertIsNone(C.option_hex(f, {"label": "x", "hex": "04"}))      # not under mask 00000011
        self.assertIsNone(C.option_hex(f, {"label": "x", "hex": "0001"}))    # two bytes for one
        self.assertIsNone(C.option_hex(f, {"label": "x", "hex": "zz"}))
        wide = field(0, 1, 0xff, "W", [["7FFF", None]])
        self.assertEqual(C.option_hex(wide, {"label": "a", "hex": "7fff"}), "7FFF")
        self.assertIsNone(C.option_hex(wide, {"label": "a", "hex": "02"}))

    def test_pinned_matches_by_did_hash_start_end_mask(self):
        self.assertTrue(C.pinned_matches(PINNED, LAYOUTS[0]))
        self.assertFalse(C.pinned_matches(PINNED, LAYOUTS[1]))
        self.assertFalse(C.pinned_matches(dict(PINNED, mask=64, hash="226c"), LAYOUTS[1]))
        self.assertFalse(C.pinned_matches(PINNED, LAYOUTS[3]))


class CheckTest(unittest.TestCase):
    def test_named_entry_over_every_layout(self):
        r = C.check([NAMED], LAYOUTS)[0]
        self.assertEqual(r["form"], "name")
        self.assertEqual(r["layouts"], 4)                                 # never a SYSTEM datagroup
        self.assertEqual(r["cafds"], {"000044ED": 3, "00004694": 1})
        self.assertEqual(r["conflicts"], [("000044ED", "008_034_260", ["3510 11-11/20", "3510 13-13/01"])])
        self.assertEqual(r["unresolved"], {"000044ED": {"On": 1}})       # 008_034_250 has no label "aktiv"
        self.assertEqual(r["single"], {"000044ED": 2, "00004694": 1})    # the layouts with one field of that name
        self.assertEqual(r["few"], 1)
        self.assertTrue(r["found"])

    def test_named_entry_found_nowhere(self):
        r = C.check([dict(NAMED, param="NOT_THERE")], LAYOUTS)[0]
        self.assertEqual((r["layouts"], r["cafds"], r["found"]), (0, {}, False))

    def test_pinned_entry_over_its_cafd_versions(self):
        r = C.check([PINNED], LAYOUTS)[0]
        self.assertEqual((r["form"], r["versions"], r["matching"]), ("pinned", 3, ["008_034_241"]))

    def test_report_names_cafds_with_their_modules(self):
        lines = C.report(C.check([NAMED, PINNED], LAYOUTS), {"000044ED": "BDC_BODY3"})
        text = "\n".join(lines)
        self.assertIn("cc: FH_KOMFORTSCHLIESSUNG_FB found in 4 layouts of 2 CAFDs: 000044ED (BDC_BODY3) x3, 00004694 x1", text)
        self.assertIn("conflict: 000044ED 008_034_260 has 2 fields named FH_KOMFORTSCHLIESSUNG_FB: 3510 11-11/20, 3510 13-13/01", text)
        self.assertIn("000044ED: option 'On' does not resolve in 1 of 2 layouts", text)
        self.assertIn("fewer than 2 options in 1 layout", text)
        self.assertIn("cc_pinned: pinned to 000044ED 3510 11-11/20 hash 226c: matches 1 of 3 versions (008_034_241)", text)


class ValidateTest(unittest.TestCase):
    def test_both_forms_pass(self):
        self.assertEqual(C.validate({"schema": 2, "entries": [NAMED, PINNED, dict(NAMED, id="x", tested=False, safety="s", note="n",
                                                                               options=[{"label": "a", "hex": "00"}, {"label": "b", "fdl": "aktiv", "hex": "01"}])]}), [])

    def test_problems(self):
        bad = [dict(NAMED, id="cc"), dict(NAMED, options=[{"label": "a"}, {"label": "b", "hex": "0g"}]),
               {k: v for k, v in NAMED.items() if k != "category"}, dict(NAMED, id="t", tested="no"),
               {k: v for k, v in PINNED.items() if k != "hash"}, dict(PINNED, id="p2", options=[{"value": "0", "label": "Off"}])]
        problems = C.validate({"schema": 2, "entries": bad})
        text = "\n".join(problems)
        for want in ("cc: the id is used twice", "cc: option 1 has neither fdl nor hex", "cc: option 2 hex 0g",
                     "cc: no category", "t: tested is not true or false", "cc_pinned: no hash", "p2: option 1 value"):
            self.assertIn(want, text)
        self.assertEqual(C.validate({"schema": 1, "entries": []}), ["schema is 1, not 2"])
        self.assertEqual(C.validate([]), ["the catalog is not an object with schema and entries"])

    def test_the_catalog_in_git_is_valid(self):
        with open(os.path.join(os.path.dirname(os.path.dirname(__file__)), "catalog.json"), encoding="utf-8") as f:
            self.assertEqual(C.validate(json.load(f)), [])


class MainTest(unittest.TestCase):
    SECRET = "c0ffee5ecret"

    def setUp(self):
        self.db = tempfile.mkdtemp()
        for lay in LAYOUTS:
            d = os.path.join(self.db, "cafd", lay["id"])
            os.makedirs(d, exist_ok=True)
            with gzip.open(os.path.join(d, lay["version"] + ".json.gz"), "wt", encoding="utf-8") as f:
                json.dump(lay, f)
        with open(os.path.join(self.db, "ecus.json"), "w", encoding="utf-8") as f:
            json.dump({"addresses": {"40": "BDC_BODY3"}, "cafd_ecu": {"000044ED": "BDC_BODY3"}}, f)
        with open(os.path.join(self.db, "keys.json"), "w", encoding="utf-8") as f:
            json.dump({"00005F9E": {"ncd": {"modulus_hex": self.SECRET, "private_exponent_hex": self.SECRET}}}, f)

    def run_main(self, entries):
        cat = os.path.join(self.db, "my-catalog.json")
        with open(cat, "w", encoding="utf-8") as f:
            json.dump({"schema": 2, "entries": entries}, f)
        opened, real = [], builtins.open

        def spy(path, *a, **k):
            opened.append(str(path))
            return real(path, *a, **k)
        out = io.StringIO()
        with mock.patch("builtins.open", spy), mock.patch("sys.stdout", out):
            code = M.main(["catalog-check", "--db", self.db, "--catalog", cat])
        self.assertFalse([p for p in opened if p.endswith("keys.json")], "keys.json was opened")
        self.assertNotIn(self.SECRET, out.getvalue())
        return code, out.getvalue()

    def test_exit_0_when_every_name_is_found(self):
        code, text = self.run_main([NAMED, PINNED])
        self.assertEqual(code, 0)
        self.assertIn("cc: FH_KOMFORTSCHLIESSUNG_FB found in 4 layouts", text)
        self.assertIn("6 layouts", text)

    def test_exit_1_when_a_name_is_found_nowhere(self):
        code, text = self.run_main([NAMED, dict(NAMED, id="gone", param="NOT_THERE")])
        self.assertEqual(code, 1)
        self.assertIn("gone: NOT_THERE found nowhere", text)

    def test_a_pinned_entry_matching_nowhere_is_reported_but_not_fatal(self):
        code, text = self.run_main([dict(PINNED, hash="0000")])
        self.assertEqual(code, 0)
        self.assertIn("matches 0 of 3 versions", text)

    def test_an_invalid_catalog_exits_1(self):
        code, text = self.run_main([dict(NAMED, options=[{"label": "a"}])])
        self.assertEqual(code, 1)
        self.assertIn("cc: option 1 has neither fdl nor hex", text)


if __name__ == "__main__":
    unittest.main()
