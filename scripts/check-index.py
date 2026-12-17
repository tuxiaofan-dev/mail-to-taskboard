"""Look only at Git's staged blobs. Never print a match or secret value."""

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


sensitive = re.compile(
    r"(?i)(?:^|/)(?:\.env(?:\.|$)|\.runtime/|[^/]*\.local\.|secrets?/|credentials?/|node_modules/|\.idea/|\.vscode/|\._|id_rsa|id_ed25519)|\.(?:key|pem|eml|mbox|db|log|pfx|p12|zip|tgz|tar|gz|sqlite3?)$"
)
patterns = {
    "private key": rb"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----",
    "service token": rb"\b(?:gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b",
    "credential URL": rb"https?://[^/\s:@]+:[^/\s@]+@",
    "literal secret": rb"""(?i)["'](?:secret|api[_-]?key|password|access_token)["']\s*:\s*["'][^\s"']{12,}["']""",
    "home path": rb"/(?:Users|home)/[^\s/]+/",
}
errors = 0
entries = git("ls-files", "--stage", "-z").split(b"\0")
for entry in filter(None, entries):
    meta, path = entry.split(b"\t", 1)
    mode, oid, _ = meta.decode().split()
    name = path.decode()
    if mode not in ("100644", "100755") or sensitive.search(name):
        print("禁止发布的路径或文件类型", name)
        errors += 1
        continue
    body = git("cat-file", "blob", oid)
    if b"\0" in body and name != "docs/dashboard.png":
        print("请审核二进制文件", name)
        errors += 1
    for kind, pattern in patterns.items():
        if re.search(pattern, body):
            print("请检查", kind, name)
            errors += 1
print("已检查暂存文件", len(entries) - 1, "风险项", errors)
sys.exit(bool(errors))
