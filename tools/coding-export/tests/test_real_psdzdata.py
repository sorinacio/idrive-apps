# SPDX-License-Identifier: GPL-3.0-or-later
"""Real data from 2026-12-11: the keys must reproduce the car's own live signatures.
Paths default to the owner's machine; the tests skip when a file is missing."""
import json
import os
import unittest

PSDZDATA = os.environ.get("PSDZDATA", r"E:\psdzdata")
RESOURCE_JAR = os.environ.get("ESYS_RESOURCE_JAR", r"C:\EC-Apps\ESG\E-Sys\lib\PsdZ\resource.jar")
SCANS = os.environ.get("CODING_SCANS", os.path.join(os.path.expanduser("~"), "Documents", "Projects", "bmw-coding-app"))
BDC_SCAN = os.path.join(SCANS, "bdc_coding_scan_20261211T2229Z.json")   # all CAF_ID erased, signatures 00
HU_SCAN = os.path.join(SCANS, "hu_mgu_coding_scan_20261211T2340Z.json")  # intact, signature valid
HAVE = all(os.path.exists(p) for p in (PSDZDATA, RESOURCE_JAR, HU_SCAN))


def verify(content, sig_page, key):
    import hashlib
    n, e = int(key["modulus_hex"], 16), int(key["public_exponent"])
    mod_len = len(key["modulus_hex"]) // 2
    if int.from_bytes(sig_page[:4], "big") != mod_len // 4:
        return False
    sig = b"".join(sig_page[4 + i:8 + i][::-1] for i in range(0, mod_len, 4))
    rec = pow(int.from_bytes(sig, "little"), e, n).to_bytes(mod_len, "little")
    digest = hashlib.new(key["digest"], content).digest()
    return rec[:len(digest)] == digest and not any(rec[len(digest):])


@unittest.skipUnless(HAVE, "psdzdata, E-Sys resource.jar or the 2026-12-11 scans not found")
class RealPsdzdataTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from coding_export.psdz_bulk import Psdz, find_openssl
        cls.psdz = Psdz(PSDZDATA, RESOURCE_JAR, find_openssl())

    @classmethod
    def tearDownClass(cls):
        cls.psdz.close()

    def test_hu_key_reproduces_live_signature(self):
        from coding_export import layout
        keys = self.psdz.all_keys("ncd")
        self.assertIn("00003F36", keys)
        xml = self.psdz.decrypt_cafd(os.path.join(PSDZDATA, "swe", "cafd", "cafd_00003e52.caf.008_010_128"))
        lay = layout.parse_cafd_xml(xml, "cafd_00003e52.caf.008_010_128")
        pages = {k.upper(): bytes.fromhex(v) for k, v in json.load(open(HU_SCAN))["pages"].items()}
        user = b"".join(pages[d["did"]] for d in lay["datagroups"] if d["cls"] == "USER")
        sys_ = {d["name"]: pages[d["did"]] for d in lay["datagroups"] if d["cls"] == "SYSTEM"}
        self.assertTrue(verify(user + sys_["TL_ID"] + sys_["CAF_ID"], sys_["SIGNATURE"], keys["00003F36"]))

    def test_l3_keys_exist_for_both_btlds(self):
        keys = self.psdz.all_keys("l3")
        self.assertIn("00005F9E", keys)
        self.assertIn("00003F36", keys)
        self.assertEqual(keys["00005F9E"]["digest"], "sha256")


# The car's CAFD versions per module (the BDC's from BDC_SCAN, the HU's from HU_SCAN).
CAR = {"BDC_BODY3": [("000044ED", "008_034_241"), ("00004694", "016_059_004"), ("000051DD", "017_074_007"),
                     ("00005665", "013_084_203"), ("00007083", "032_142_002"), ("000017BD", "203_070_002"),
                     ("00001DF8", "016_071_000")],
       "HU_MGU": [("00003E52", "008_010_128")]}
DB = os.environ.get("CODING_DB", os.path.join(os.path.dirname(os.path.dirname(__file__)), "coding-db"))


@unittest.skipUnless(os.path.exists(os.path.join(DB, "index.json")), "coding-db not built")
class RealDatabaseTest(unittest.TestCase):
    def _layout(self, cid, ver):
        import gzip
        return json.loads(gzip.open(os.path.join(DB, "cafd", cid, ver + ".json.gz")).read())

    def _field(self, lay, did, start, mask):
        dg = next(d for d in lay["datagroups"] if d["did"] == did)
        return dg, next(f for f in dg["fields"] if f["start"] == start and f["mask"] == mask)

    def test_names_confirmed_on_the_car(self):
        dg, f = self._field(self._layout("00007083", "032_142_002"), "3070", 14, 3)
        self.assertEqual((dg["group"], f["name"]), ("LceConfiguration", "PIA_DEFAULT_TIPPBLINKEN_AB_2018"))
        self.assertEqual(self._field(self._layout("000044ED", "008_034_241"), "3510", 11, 32)[1]["name"],
                         "FH_KOMFORTSCHLIESSUNG_FB")
        self.assertEqual(self._field(self._layout("00003E52", "008_010_128"), "3000", 0, 4)[1]["name"],
                         "5_FACH_TIPPBLINKEN")

    def test_catalog_entries_resolve_on_the_cars_layouts(self):
        """The simple list in git against the car's own CAFD versions (each module's, as the service sees them): no entry
        of the car's modules meets a conflict or too few options there, and the first three find the fields confirmed on
        the car with all their options. (An entry may well be missing on this car: the list is for many cars.)"""
        from coding_export import catalog_check as C
        with open(os.path.join(os.path.dirname(os.path.dirname(__file__)), "catalog.json"), encoding="utf-8") as f:
            cat = json.load(f)
        confirmed = {"comfort_close_key": ("3510", 11, 11, 32, ["00", "01"]),
                     "turn_signal_default": ("3070", 14, 14, 3, ["00", "01", "02"]),
                     "five_flash_menu": ("3000", 0, 0, 4, ["00", "01"])}
        layouts = {m: [self._layout(c, v) for c, v in vers] for m, vers in CAR.items()}
        seen = set()
        for e in cat["entries"]:
            for m in (m for m in CAR if m.startswith(e["module"])):
                if "param" not in e:
                    continue
                r = C.resolve(e, layouts[m])
                self.assertIn(r["status"], ("ok", "missing"), (e["id"], m, r))
                if e["id"] in confirmed:
                    f = r["field"]
                    self.assertEqual((r["did"], f["start"], f["end"], f["mask"], [h for h, _ in r["options"]]), confirmed[e["id"]])
                    seen.add(e["id"])
        self.assertEqual(seen, set(confirmed))

    def test_bdc_layouts_cover_the_backup(self):
        scan = json.load(open(BDC_SCAN))
        for c in scan["cafds"]:
            cid, ver = c["cafd"][5:13].upper(), c["cafd"].split(".caf.")[1]
            lay = self._layout(cid, ver)
            self.assertEqual({d["did"] for d in lay["datagroups"]}, {k.upper() for k in c["pages"]})
            for d in lay["datagroups"]:
                self.assertEqual(len(c["pages"][d["did"]]) // 2, d["length"], d["did"])

    def test_keys(self):
        keys = json.load(open(os.path.join(DB, "keys.json")))
        for b in ("00005F9E", "00003F36"):
            self.assertIsNotNone(keys[b]["ncd"], b)
            self.assertIsNotNone(keys[b]["l3"], b)


if __name__ == "__main__":
    unittest.main()
