# SPDX-License-Identifier: GPL-3.0-or-later
"""A decrypted CAFD XML -> the compact layout the MGU service reads."""
import hashlib
import re
import xml.etree.ElementTree as ET

_NAME = re.compile(r"^cafd_([0-9A-Fa-f]{8})\.caf\.(\d{3}_\d{3}_\d{3})$")


def parse_cafd_name(file_name):
    m = _NAME.match(file_name)
    return (m.group(1).upper(), m.group(2)) if m else None


def norm_mask(mask):
    s = (mask or "").strip().lower()
    return s if s.endswith("b") else s + "b"


def layout_hash(functions):
    s = ";".join("%d:%d:%s" % (int(st), int(en), norm_mask(mk)) for st, en, mk in functions)
    return hashlib.md5(s.encode("ascii")).hexdigest()[:16]


def _local(tag):
    return tag.rsplit("}", 1)[-1]


def _child(el, name):
    return next((c for c in el.iter() if _local(c.tag) == name), None)


def parse_cafd_xml(xml, cafd_name):
    cid, ver = parse_cafd_name(cafd_name)
    root = ET.fromstring(xml)
    header = _child(root, "sweHeader")
    out = {"cafd": cafd_name, "id": cid, "version": ver,
           "sign": ((header.get("ncdSignAddress") if header is not None else "") or "").upper(), "datagroups": []}
    for dg in root.iter():
        if _local(dg.tag) != "datagroup":
            continue
        fields, funcs = [], []
        for fn in dg:
            if _local(fn.tag) != "function":
                continue
            si = _child(fn, "storageInfo")
            start, end, mask = int(_child(si, "start").text), int(_child(si, "end").text), _child(si, "mask").text
            values = []
            for cp in fn:
                if _local(cp.tag) != "condParam":
                    continue
                hx = "".join((u.text or "").strip() for u in cp.iter() if _local(u.tag) == "unitVal").upper()
                if hx and hx not in values:
                    values.append(hx)
            funcs.append((start, end, mask))
            fields.append({"start": start, "end": end, "mask": int(norm_mask(mask)[:-1], 2), "name": None,
                           "values": [{"hex": v, "label": None} for v in values]})
        out["datagroups"].append({
            "did": dg.get("address").upper(), "cls": dg.get("datagroupClass"), "name": dg.get("name") or ".",
            "length": int(dg.get("units"), 16), "hash": layout_hash(funcs), "group": None, "fields": fields})
    return out
