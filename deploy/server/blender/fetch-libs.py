#!/usr/bin/env python3
"""Shared libraries the headless Blender needs that the server image may lack,
taken from Debian bookworm .deb packages and verified end to end: the Release
file's hash of the Packages index, then the package hash from that index.
They are extracted (not installed) to <tools>/libs-bookworm; the Blender MCP puts
that folder on LD_LIBRARY_PATH of the Blender process only. Once the image ships
the packages (deploy/server/Dockerfile: libsm6, libice6) this folder is harmless.

  python3 fetch-libs.py [package ...]      # default: libsm6 libice6
"""
import hashlib, lzma, os, re, subprocess, sys, tempfile, urllib.request, shutil
B = "https://deb.debian.org/debian"
TOOLS = os.environ.get("GORA_BLENDER_TOOLS", "/srv/gora/profile/tools/blender")
PKGS = sys.argv[1:] or ["libsm6", "libice6"]
def get(u): return urllib.request.urlopen(u, timeout=120).read()
rel = get(B + "/dists/bookworm/InRelease").decode()
m = re.search(r"^ ([0-9a-f]{64})\s+\d+\s+main/binary-amd64/Packages\.xz$", rel, re.M)
pk = get(B + "/dists/bookworm/main/binary-amd64/Packages.xz")
assert hashlib.sha256(pk).hexdigest() == m.group(1), "Packages.xz hash mismatch"
text = lzma.decompress(pk).decode()
info = {}
for stanza in text.split("\n\n"):
    d = dict(l.split(": ", 1) for l in stanza.splitlines() if ": " in l and not l.startswith(" "))
    if d.get("Package") in PKGS: info[d["Package"]] = d
out = os.path.join(TOOLS, "libs-bookworm"); os.makedirs(out, exist_ok=True)
tmp = tempfile.mkdtemp(dir=TOOLS)
for p in PKGS:
    d = info[p]; deb = get(B + "/" + d["Filename"])
    assert hashlib.sha256(deb).hexdigest() == d["SHA256"], p + " hash mismatch"
    f = os.path.join(tmp, p + ".deb"); open(f, "wb").write(deb)
    subprocess.check_call(["dpkg-deb", "-x", f, os.path.join(tmp, p)])
    lib = os.path.join(tmp, p, "usr/lib/x86_64-linux-gnu")
    for n in os.listdir(lib):
        if ".so" in n: subprocess.check_call(["cp", "-a", os.path.join(lib, n), out])
    print(p, d["Version"], d["SHA256"])
shutil.rmtree(tmp)
