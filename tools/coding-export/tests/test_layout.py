# SPDX-License-Identifier: GPL-3.0-or-later
import hashlib
import unittest

from coding_export import layout

XML = b"""<?xml version="1.0"?>
<caf xmlns="http://bmw.com/2005/psdz.data.caf"><sweHeader ncdSignAddress="3456"/><data>
<datagroup address="3070" datagroupClass="USER" name="." units="10">
 <function name="."><storageInfo><start>14</start><end>14</end><size>x</size><mask>00000011b</mask></storageInfo>
  <condParam><paramName>.</paramName><values><unitVal position="0">01</unitVal></values></condParam>
  <condParam><paramName>.</paramName><values><unitVal position="0">00</unitVal></values></condParam>
  <condParam><paramName>.</paramName><values><unitVal position="0">02</unitVal></values></condParam>
  <condParam><paramName>.</paramName><values><unitVal position="0">01</unitVal></values></condParam>
 </function>
 <function name="."><storageInfo><start>0</start><end>1</end><size>x</size><mask>11111111b</mask></storageInfo>
  <condParam><paramName>.</paramName><values><unitVal position="0">7f</unitVal><unitVal position="1">ff</unitVal></values></condParam>
 </function>
 <function name="."><storageInfo><start>2</start><end>2</end><size>x</size><mask>11111111b</mask></storageInfo>
  <calcValue>sys:x()</calcValue>
 </function>
</datagroup>
<datagroup address="3455" datagroupClass="SYSTEM" name="CAF_ID" units="08">
 <function name="CAF_ID"><storageInfo><start>0</start><end>7</end><size>x</size><mask>11111111b</mask></storageInfo></function>
</datagroup>
</data></caf>"""


class LayoutTest(unittest.TestCase):
    def test_cafd_name(self):
        self.assertEqual(layout.parse_cafd_name("cafd_00007083.caf.032_142_002"), ("00007083", "032_142_002"))
        self.assertEqual(layout.parse_cafd_name("cafd_000044ed.caf.008_034_241"), ("000044ED", "008_034_241"))
        self.assertIsNone(layout.parse_cafd_name("cafd_00007083.xml"))

    def test_hash_matches_opencafdmap_definition(self):
        funcs = [(14, 14, "00000011b"), (0, 1, "11111111B"), (2, 2, "11111111")]
        want = hashlib.md5(b"14:14:00000011b;0:1:11111111b;2:2:11111111b").hexdigest()[:16]
        self.assertEqual(layout.layout_hash(funcs), want)

    def test_parse(self):
        lay = layout.parse_cafd_xml(XML, "cafd_00007083.caf.032_142_002")
        self.assertEqual((lay["id"], lay["version"], lay["sign"]), ("00007083", "032_142_002", "3456"))
        dg = lay["datagroups"][0]
        self.assertEqual((dg["did"], dg["cls"], dg["name"], dg["length"]), ("3070", "USER", ".", 16))
        self.assertEqual(dg["hash"], layout.layout_hash([(14, 14, "00000011b"), (0, 1, "11111111b"), (2, 2, "11111111b")]))
        f0, f1, f2 = dg["fields"]
        self.assertEqual((f0["start"], f0["end"], f0["mask"]), (14, 14, 3))
        self.assertEqual([v["hex"] for v in f0["values"]], ["01", "00", "02"])
        self.assertEqual([v["hex"] for v in f1["values"]], ["7FFF"])
        self.assertEqual(f2["values"], [])
        self.assertEqual(lay["datagroups"][1]["name"], "CAF_ID")
        self.assertEqual(lay["datagroups"][1]["length"], 8)

    def test_header_without_sign_address(self):
        xml = XML.replace(b' ncdSignAddress="3456"', b"")
        self.assertEqual(layout.parse_cafd_xml(xml, "cafd_00007083.caf.032_142_002")["sign"], "")
        xml = XML.replace(b'<sweHeader ncdSignAddress="3456"/>', b"")
        self.assertEqual(layout.parse_cafd_xml(xml, "cafd_00007083.caf.032_142_002")["sign"], "")


if __name__ == "__main__":
    unittest.main()
