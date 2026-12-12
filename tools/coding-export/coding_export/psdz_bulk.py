# SPDX-License-Identifier: GPL-3.0-or-later
"""psdzdata in bulk: the E-Sys keystore opened once, every CAFD decrypted with openssl, every BTLD's key.
Reuses evocode (EVOCODE_PATH, see __init__)."""
import gzip
import os
import re
import shutil
import subprocess
import tempfile
import warnings
import xml.etree.ElementTree as ET
from pathlib import Path

from evocode import caf, keys as ekeys, psdz

KINDS = {"ncd": ("sec_ncdkeys.xml", "NCodSigKey"), "l3": ("sec_auth_l3.xml", "AuthenticationKey")}
_DIGESTS = {"MD5": "md5", "SHA-256": "sha256", "SHA256": "sha256", "SHA-1": "sha1"}


def find_openssl():
    for cand in (shutil.which("openssl"), r"C:\Program Files\Git\mingw64\bin\openssl.exe",
                 r"C:\Program Files\Git\usr\bin\openssl.exe"):
        if cand and os.path.exists(cand):
            return cand
    raise FileNotFoundError("openssl not found (install Git for Windows or put openssl on PATH)")


def _local(tag):
    return tag.rsplit("}", 1)[-1]


class Psdz:
    def __init__(self, psdzdata, resource_jar, openssl):
        from cryptography.hazmat.primitives.serialization import Encoding, load_pem_private_key, pkcs12
        self.root, self.openssl = Path(psdzdata), openssl
        sec = self.root / "security"
        lic = sec / "sec_security.lic"
        self.password = psdz.derive_password(lic, resource_jar=Path(resource_jar))
        der = psdz.keystore_der(lic)
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="PKCS#12 bundle could not be parsed as DER")
            self.esys_priv, _cert, chain = pkcs12.load_key_and_certificates(der, self.password)
        recips = [c for c in (chain or []) if "Codier-Encrypt" in c.subject.rfc4514_string()]
        if not recips:
            raise KeyError("recipient cert Codier-Encrypt not found in sec_security.lic")
        self.tmp = tempfile.mkdtemp(prefix="coding-export-")
        p12 = os.path.join(self.tmp, "ks.p12")
        with open(p12, "wb") as f:
            f.write(der)
        self.rcert = os.path.join(self.tmp, "recip.pem")
        with open(self.rcert, "wb") as f:
            f.write(recips[0].public_bytes(Encoding.PEM))
        dump = subprocess.run([openssl, "pkcs12", "-legacy", "-in", p12, "-passin",
                               "pass:" + self.password.decode(), "-nodes"], capture_output=True, text=True).stdout
        n = recips[0].public_key().public_numbers().n
        self.rkey = None
        for block in re.findall(r"-----BEGIN PRIVATE KEY-----.*?-----END PRIVATE KEY-----", dump, re.S):
            if load_pem_private_key(block.encode(), password=None).public_key().public_numbers().n == n:
                self.rkey = os.path.join(self.tmp, "recip_key.pem")
                with open(self.rkey, "w") as f:
                    f.write(block)
                break
        if self.rkey is None:
            raise KeyError("Codier-Encrypt private key not found in the keystore")

    def decrypt_cafd(self, path):
        work = tempfile.mkdtemp(dir=self.tmp)
        try:
            cms, plain = os.path.join(work, "cms.der"), os.path.join(work, "plain.bin")
            with open(cms, "wb") as f:
                f.write(caf.cms_from_caf(path))
            r = subprocess.run([self.openssl, "cms", "-decrypt", "-inform", "DER", "-in", cms, "-inkey", self.rkey,
                                "-recip", self.rcert, "-binary", "-out", plain], capture_output=True)
            if r.returncode != 0:
                raise RuntimeError("openssl cms -decrypt %s: %s" % (path, r.stderr.decode(errors="replace")[:200]))
            with open(plain, "rb") as f:
                data = f.read()
            return gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def all_keys(self, kind):
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        from cryptography.hazmat.primitives.serialization import load_der_private_key
        file_name, elem = KINDS[kind]
        sec = self.root / "security"
        src = sec / file_name
        root = ET.parse(src).getroot()
        aes = ekeys._unwrap_session_key(sec / "sec_keyreference.xml", self.esys_priv, root.get("encKeyRef"))
        out = {}
        for el in root.iter():
            if _local(el.tag) != elem:
                continue
            bl = next((c.text for c in el.iter() if _local(c.tag) == "BL_ID"), "") or ""
            m = re.match(r"btld-([0-9a-fA-F]{8})", bl.strip())
            kd = next((c for c in el.iter() if _local(c.tag) == "keyData"), None)
            if not m or kd is None or not (kd.text or "").strip():
                continue
            try:
                dec = Cipher(algorithms.AES(aes), modes.CBC(b"\x00" * 16)).decryptor()
                pt = dec.update(ekeys._bytes_of(kd.text)) + dec.finalize()
                if pt and pt[-1] <= 16:
                    pt = pt[:-pt[-1]]
                nums = load_der_private_key(pt, password=None).private_numbers()
                nums.public_numbers.e  # RSA only: EC keys have no exponent
            except Exception:  # noqa: BLE001 - an entry that does not decrypt (or is not RSA) is skipped, not fatal
                continue
            btld = m.group(1).upper()
            out[btld] = {
                "btld": btld, "kind": kind,
                "digest": _DIGESTS.get((kd.get("digestAlg") or "").upper().replace(" ", "-"), "md5"),
                "test_key": str(el.get("testKey", "")).lower() == "true",
                "public_exponent": nums.public_numbers.e,
                "modulus_hex": "%x" % nums.public_numbers.n,
                "private_exponent_hex": "%x" % nums.d,
            }
        return out

    def close(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
