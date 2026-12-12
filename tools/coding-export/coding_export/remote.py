# SPDX-License-Identifier: GPL-3.0-or-later
"""The database to the MGU, the backups back (ssh + tar; the MGU's tar is bsdtar 3.3.2, whose archive without
-f is the tape /dev/st0, so every tar names stdin or stdout with -f -)."""
import io
import os
import shlex
import subprocess
import tarfile

def push_script(base):
    """Busybox-sh script: extract to db.new, validate, chmod keys, swap with rollback."""
    n, d, o = base + "/db.new", base + "/db", base + "/db.old"
    return (
        "set -e; rm -rf %(n)s; mkdir -p %(n)s; "
        "tar -x -f - -C %(n)s || { rm -rf %(n)s; echo 'push: tar extract failed' >&2; exit 1; }; "
        "if [ ! -f %(n)s/db/keys.json ] || [ ! -f %(n)s/db/index.json ]; then "
        "rm -rf %(n)s; echo 'push: tree lacks db/keys.json or db/index.json' >&2; exit 1; fi; "
        "chmod 600 %(n)s/db/keys.json; "
        "rm -rf %(o)s; "
        "if [ -d %(d)s ]; then mv %(d)s %(o)s; fi; "
        "if ! mv %(n)s/db %(d)s; then "
        "if [ -d %(o)s ]; then mv %(o)s %(d)s; fi; echo 'push: swap failed, rolled back' >&2; exit 1; fi; "
        "rm -rf %(n)s %(o)s; "
        "ls %(d)s | head" % {"n": n, "d": d, "o": o})


PUSH_SCRIPT = push_script("/var/opt/coding")


def extra_ssh_opts(opts=None, env=None):
    """More ssh arguments: CODING_SSH_OPTS split as a shell would (e.g. "-o UserKnownHostsFile=/path/known_hosts"),
    then each --ssh-opt as `-o <opt>`."""
    env = os.environ if env is None else env
    out = shlex.split(env.get("CODING_SSH_OPTS", ""))
    for o in opts or ():
        out += ["-o", o]
    return out


def ssh_base(host, port, key, extra=()):
    return (["ssh", "-i", key, "-p", str(port), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10"] + list(extra) +
            ["root@" + host])


def db_tar(db_dir):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as t:
        for base, _dirs, files in os.walk(db_dir):
            for name in sorted(files):
                path = os.path.join(base, name)
                rel = os.path.relpath(path, db_dir).replace(os.sep, "/")
                info = t.gettarinfo(path, arcname="db/" + rel)
                info.mode = 0o600 if rel == "keys.json" else 0o644
                info.uid = info.gid = 0
                info.uname = info.gname = "root"
                with open(path, "rb") as f:
                    t.addfile(info, f)
    return buf.getvalue()


def push(db_dir, host, port, key, ssh_opts=None):
    for need in ("keys.json", "index.json"):
        if not os.path.isfile(os.path.join(db_dir, need)):
            raise ValueError("refusing to push: %s has no %s" % (db_dir, need))
    r = subprocess.run(ssh_base(host, port, key, extra_ssh_opts(ssh_opts)) + [PUSH_SCRIPT], input=db_tar(db_dir),
                       capture_output=True)
    if r.returncode != 0:
        raise RuntimeError("push failed: %s" % r.stderr.decode(errors="replace")[-400:])
    return r.stdout.decode(errors="replace")


def pull_backups(out_dir, host, port, key, ssh_opts=None):
    r = subprocess.run(ssh_base(host, port, key, extra_ssh_opts(ssh_opts)) + ["tar -c -f - -C /var/opt/coding backups"],
                       capture_output=True)
    if r.returncode != 0:
        raise RuntimeError("pull failed: %s" % r.stderr.decode(errors="replace")[-400:])
    os.makedirs(out_dir, exist_ok=True)
    n = 0
    with tarfile.open(fileobj=io.BytesIO(r.stdout)) as t:
        for m in t.getmembers():
            if m.isfile() and not m.name.startswith("/") and ".." not in m.name.split("/"):
                t.extract(m, out_dir, filter="data")
                n += 1
    return n
