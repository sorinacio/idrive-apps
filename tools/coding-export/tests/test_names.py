# SPDX-License-Identifier: GPL-3.0-or-later
import gzip
import os
import tempfile
import unittest

from coding_export import layout, names

FUNCS = [(14, 14, "00000011b"), (14, 14, "00001100b")]
HASH = layout.layout_hash(FUNCS)


def _layout():
    return {"datagroups": [{"did": "3070", "hash": HASH, "group": None, "fields": [
        {"start": 14, "end": 14, "mask": 3, "name": None, "values": [{"hex": "01", "label": None}, {"hex": "02", "label": None}]},
        {"start": 14, "end": 14, "mask": 12, "name": None, "values": [{"hex": "00", "label": None}]}]},
        {"did": "3071", "hash": "ffffffffffffffff", "group": None, "fields": [
            {"start": 0, "end": 0, "mask": 1, "name": None, "values": []}]}]}


# The first 10 lines of OpenCAFDMap's names/HU_MGU.tsv (names-cache), as published: the column line is a comment.
REAL_HU_MGU = [
    '# Open CAFD Map community names. Tab separated, UTF-8. One row = one name, version independent.',
    '# cafd_id  address  start  end  mask  value_hex  name  comment',
    '#  - group name:    start/end/mask/value_hex empty',
    '#  - function name: value_hex empty      - value name: all columns',
    '#  - comment-only function row: name empty, comment set',
    '# Say where a name comes from in the comment (screenshot, BimmerCode diff, table, ...).',
    '# --- from BimmerCode backup diffs (2026-10), cross-checked with cheat sheets ---',
    '00003E52\t3000\t31\t31\t00110000b\t\t\tDRL selectable in Lights menu: BimmerCode change 2026-10-02 18:49; value 02 is the SA8TN value (Daytime driving lights selectable by Lights menu)',
    '00003E52\t3002\t0\t0\t00001111b\t\t\tSound system type: BimmerCode change 2026-10-02 18:49: 01 HiFi SA676, 02 Harman Kardon SA688, 03 Bowers & Wilkins (per user, from BimmerCode)',
    '00003E52\t3002\t0\t0\t00001111b\t01\tHiFi (SA676)\t',
]


class NamesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        rows = ["# kind\taddress\tlayout_hash\tstart\tend\tmask\tvalue_hex\tname",
                "G\t3070\t%s\t\t\t\t\tLceConfiguration" % HASH,
                "F\t3070\t%s\t14\t14\t00000011b\t\tPIA_DEFAULT_TIPPBLINKEN_AB_2018" % HASH,
                "V\t3070\t%s\t14\t14\t00000011b\t02\tFuenffachblinken" % HASH,
                "F\t3071\t0000000000000000\t0\t0\t00000001b\t\tWRONG_LAYOUT"]
        self.pack = os.path.join(self.tmp, "00007083.tsv.gz")
        with gzip.open(self.pack, "wt", encoding="utf-8") as f:
            f.write("\n".join(rows) + "\n")
        with open(os.path.join(self.tmp, "BDC_BODY3.tsv"), "w", encoding="utf-8") as f:
            f.write("cafd_id\taddress\tstart\tend\tmask\tvalue_hex\tname\tcomment\n00007083\t3070\t\t\t\t\tLceConfiguration\t\n")

    def test_apply_exact_layout_only(self):
        lay = _layout()
        named = names.apply(lay, names.load_pack(self.pack))
        self.assertEqual(named, 1)
        dg = lay["datagroups"][0]
        self.assertEqual(dg["group"], "LceConfiguration")
        self.assertEqual(dg["fields"][0]["name"], "PIA_DEFAULT_TIPPBLINKEN_AB_2018")
        self.assertEqual([v["label"] for v in dg["fields"][0]["values"]], [None, "Fuenffachblinken"])
        self.assertIsNone(dg["fields"][1]["name"])
        self.assertIsNone(lay["datagroups"][1]["fields"][0]["name"])  # other layout: never by position

    def test_value_only_in_pack_is_added(self):
        lay = _layout()
        lay["datagroups"][0]["fields"][0]["values"] = [{"hex": "01", "label": None}]
        names.apply(lay, names.load_pack(self.pack))
        self.assertEqual([(v["hex"], v["label"]) for v in lay["datagroups"][0]["fields"][0]["values"]],
                         [("01", None), ("02", "Fuenffachblinken")])

    def test_ecu_names(self):
        self.assertEqual(names.load_ecu_names(self.tmp), {"00007083": "BDC_BODY3"})

    def _names(self, name, lines):
        d = tempfile.mkdtemp()
        with open(os.path.join(d, name), "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(lines) + "\n")
        return names.load_ecu_names(d)

    def test_ecu_names_real_file(self):
        """F6: the # lines are skipped; the column line is found in the comment."""
        self.assertEqual(len(REAL_HU_MGU), 10)
        self.assertEqual(self._names("HU_MGU.tsv", REAL_HU_MGU), {"00003E52": "HU_MGU"})

    def test_ecu_names_column_from_the_comment_or_zero(self):
        rows = ["0000ABCD\t3000\t\t\t\t\tGroup\t"]
        self.assertEqual(self._names("FOO.tsv", ["# no column line here"] + rows), {"0000ABCD": "FOO"})
        moved = ["# address  cafd_id  start  end  mask  value_hex  name  comment", "3000\t0000ABCD\t\t\t\t\tGroup\t"]
        self.assertEqual(self._names("BAR.tsv", moved), {"0000ABCD": "BAR"})
        self.assertEqual(self._names("legacy_FOO.tsv", rows), {})

    def test_group_name_falls_back_to_the_star_row(self):
        """F7: a G row with hash * names the group of any layout; fields stay by exact hash."""
        rows = ["# kind\taddress\tlayout_hash\tstart\tend\tmask\tvalue_hex\tname",
                "G\t3070\t*\t\t\t\t\tStarName",
                "G\t3071\t*\t\t\t\t\tOnlyStar",
                "G\t3070\t%s\t\t\t\t\tExactName" % HASH,
                "F\t3070\t%s\t14\t14\t00000011b\t\tPIA_DEFAULT_TIPPBLINKEN_AB_2018" % HASH]
        pack = os.path.join(self.tmp, "star.tsv.gz")
        with gzip.open(pack, "wt", encoding="utf-8") as f:
            f.write("\n".join(rows) + "\n")
        lay = _layout()
        names.apply(lay, names.load_pack(pack))
        self.assertEqual(lay["datagroups"][0]["group"], "ExactName")
        self.assertEqual(lay["datagroups"][1]["group"], "OnlyStar")
        self.assertIsNone(lay["datagroups"][1]["fields"][0]["name"])
        rows[3] = "G\t3070\tffffffffffffffff\t\t\t\t\tOtherLayout"
        with gzip.open(pack, "wt", encoding="utf-8") as f:
            f.write("\n".join(rows) + "\n")
        lay = _layout()
        names.apply(lay, names.load_pack(pack))
        self.assertEqual(lay["datagroups"][0]["group"], "StarName")
        self.assertEqual(lay["datagroups"][0]["fields"][0]["name"], "PIA_DEFAULT_TIPPBLINKEN_AB_2018")


if __name__ == "__main__":
    unittest.main()
