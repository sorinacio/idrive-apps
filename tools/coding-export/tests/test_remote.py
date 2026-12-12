# SPDX-License-Identifier: GPL-3.0-or-later
import io
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

from coding_export import remote
from coding_export import __main__ as cli


class RemoteTest(unittest.TestCase):
    def test_db_tar_modes_and_names(self):
        db = tempfile.mkdtemp()
        os.makedirs(os.path.join(db, "cafd", "00007083"))
        for rel, body in (("keys.json", "{}"), ("index.json", "{}"), ("cafd/00007083/032_142_002.json.gz", "x")):
            with open(os.path.join(db, rel), "w") as f:
                f.write(body)
        t = tarfile.open(fileobj=io.BytesIO(remote.db_tar(db)))
        members = {m.name: m.mode for m in t.getmembers() if m.isfile()}
        self.assertEqual(members, {"db/keys.json": 0o600, "db/index.json": 0o644,
                                   "db/cafd/00007083/032_142_002.json.gz": 0o644})

    def test_ssh_and_push_script(self):
        self.assertEqual(remote.ssh_base("192.168.0.169", 2222, "k"),
                         ["ssh", "-i", "k", "-p", "2222", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
                          "root@192.168.0.169"])
        s = remote.PUSH_SCRIPT
        self.assertEqual(s, remote.push_script("/var/opt/coding"))
        # the MGU's tar is bsdtar 3.3.2, whose archive without -f is the tape /dev/st0: name stdin
        self.assertIn("tar -x -f - -C /var/opt/coding/db.new", s)
        self.assertIn("mv /var/opt/coding/db.new/db /var/opt/coding/db", s)
        self.assertIn("chmod 600 /var/opt/coding/db.new/db/keys.json", s)

    def test_extra_ssh_options(self):
        """F11: CODING_SSH_OPTS is split as a shell would; each --ssh-opt is an ssh -o option."""
        env = {"CODING_SSH_OPTS": "-o 'UserKnownHostsFile=/tmp/my hosts' -o StrictHostKeyChecking=yes"}
        self.assertEqual(remote.extra_ssh_opts(["ConnectTimeout=5"], env),
                         ["-o", "UserKnownHostsFile=/tmp/my hosts", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5"])
        self.assertEqual(remote.extra_ssh_opts(None, {}), [])
        self.assertEqual(remote.ssh_base("h", 22, "k", ["-o", "X=1"]),
                         ["ssh", "-i", "k", "-p", "22", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "X=1", "root@h"])

    def test_push_and_pull_pass_the_ssh_options(self):
        """F11: the command push and pull-backups run carries both kinds of options, before the host."""
        db = tempfile.mkdtemp()
        for rel in ("keys.json", "index.json"):
            with open(os.path.join(db, rel), "w") as f:
                f.write("{}")
        empty = io.BytesIO()
        tarfile.open(fileobj=empty, mode="w").close()
        calls = []

        def run(argv, **kw):
            calls.append(argv)
            return subprocess.CompletedProcess(argv, 0, stdout=empty.getvalue() if "tar -c" in argv[-1] else b"ok", stderr=b"")
        with mock.patch.object(remote.subprocess, "run", run), \
                mock.patch.dict(os.environ, {"CODING_SSH_OPTS": "-o UserKnownHostsFile=/s/kh"}):
            remote.push(db, "h", 2222, "k", ["StrictHostKeyChecking=yes"])
            remote.pull_backups(tempfile.mkdtemp(), "h", 2222, "k", ["StrictHostKeyChecking=yes"])
        want = ["ssh", "-i", "k", "-p", "2222", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
                "-o", "UserKnownHostsFile=/s/kh", "-o", "StrictHostKeyChecking=yes", "root@h"]
        self.assertEqual([c[:-1] for c in calls], [want, want])
        self.assertEqual(calls[0][-1], remote.PUSH_SCRIPT)
        # bsdtar on the MGU writes to the tape /dev/st0 without -f: name stdout
        self.assertEqual(calls[1][-1], "tar -c -f - -C /var/opt/coding backups")

    def test_cli_forwards_ssh_opt(self):
        seen = []
        with mock.patch.object(cli.R, "push", lambda *a: seen.append(("push",) + a) or "ok"), \
                mock.patch.object(cli.R, "pull_backups", lambda *a: seen.append(("pull",) + a) or 0), \
                mock.patch("builtins.print"):
            cli.main(["push", "--key", "k", "--ssh-opt", "A=1", "--ssh-opt", "B=2"])
            cli.main(["pull-backups", "--key", "k", "--ssh-opt", "A=1"])
            cli.main(["push", "--key", "k"])
        self.assertEqual(seen, [("push", "coding-db", "192.168.0.169", 2222, "k", ["A=1", "B=2"]),
                                ("pull", "coding-backups", "192.168.0.169", 2222, "k", ["A=1"]),
                                ("push", "coding-db", "192.168.0.169", 2222, "k", [])])

    def test_push_refuses_incomplete_db(self):
        db = tempfile.mkdtemp()
        with open(os.path.join(db, "index.json"), "w") as f:
            f.write("{}")
        with self.assertRaises(ValueError):
            remote.push(db, "host.invalid", 22, "nokey")


def _tar_of(files):
    d = tempfile.mkdtemp()
    for rel, body in files.items():
        with open(os.path.join(d, rel), "w") as f:
            f.write(body)
    return remote.db_tar(d)


@unittest.skipUnless(shutil.which("sh"), "no sh")
class PushScriptTest(unittest.TestCase):
    def setUp(self):
        self.base = tempfile.mkdtemp().replace("\\", "/")
        os.makedirs(self.base + "/db")
        with open(self.base + "/db/old.txt", "w") as f:
            f.write("old")

    def run_script(self, data):
        return subprocess.run(["sh", "-c", remote.push_script(self.base)], input=data, capture_output=True)

    def test_success_replaces_db(self):
        r = self.run_script(_tar_of({"keys.json": "{}", "index.json": "{}"}))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(os.listdir(self.base)), ["db"])
        self.assertEqual(sorted(os.listdir(self.base + "/db")), ["index.json", "keys.json"])
        if sys.platform != "win32":
            self.assertEqual(os.stat(self.base + "/db/keys.json").st_mode & 0o777, 0o600)

    def test_invalid_tree_keeps_old_db(self):
        for data in (_tar_of({"index.json": "{}"}), b""):
            r = self.run_script(data)
            self.assertNotEqual(r.returncode, 0)
            self.assertEqual(os.listdir(self.base + "/db"), ["old.txt"])
            self.assertFalse(os.path.exists(self.base + "/db.new"))


if __name__ == "__main__":
    unittest.main()
