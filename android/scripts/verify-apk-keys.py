#!/usr/bin/env python3
"""Proves a built APK embeds the pinned release public key and the pairing enrollment key, by reading them back out of the APK.

  python3 -I scripts/verify-apk-keys.py --apk <apk> --pubkey-file <file> [--enroll-key <file>] [--no-enroll-key-required]

BuildConfig.GORA_UPDATE_PUBKEY (base64 of the raw 32-byte Ed25519 key) and BuildConfig.GORA_ENROLL_KEY (base64 of the key file text, one trailing
newline) end up as plain strings in the string table of classes*.dex. This opens the APK, searches every dex for the strings computed from the files given
and exits 1 if one is missing (a build with a wrong, stale or absent key). Nothing secret is printed: only which key is missing.
Accepts the public key as raw base64, PEM/SPKI or an `ssh-ed25519` line (as android/app/build.gradle does).
"""
import argparse, base64, sys, zipfile


def pub_b64(text):
    lines = [l for l in text.strip().splitlines() if not l.startswith("-----")]
    parts = lines[0].split() if len(lines) == 1 and lines[0].startswith("ssh-ed25519") else None
    b64 = parts[1] if parts else "".join("".join(lines).split())
    raw = base64.b64decode(b64, validate=True)
    if not 32 <= len(raw) <= 64:
        raise ValueError("not an Ed25519 public key")
    return base64.b64encode(raw[-32:]).decode()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apk", required=True)
    ap.add_argument("--pubkey-file", required=True)
    ap.add_argument("--enroll-key")
    ap.add_argument("--no-enroll-key-required", action="store_true")
    a = ap.parse_args()
    try:
        want_pub = pub_b64(open(a.pubkey_file).read())
    except Exception as e:
        print(f"verify-apk-keys: cannot read a public key from {a.pubkey_file}: {e.__class__.__name__}", file=sys.stderr); return 1
    wants = {"update public key": want_pub.encode()}
    if a.enroll_key:
        try:
            text = open(a.enroll_key).read().strip()
        except OSError:
            print(f"verify-apk-keys: cannot read the enrollment key file {a.enroll_key}", file=sys.stderr); return 1
        if not text:
            print("verify-apk-keys: the enrollment key file is empty", file=sys.stderr); return 1
        wants["enrollment key"] = base64.b64encode((text + "\n").encode())
    elif not a.no_enroll_key_required:
        print("verify-apk-keys: --enroll-key is required (or --no-enroll-key-required)", file=sys.stderr); return 1
    try:
        z = zipfile.ZipFile(a.apk)
        dexes = [z.read(n) for n in z.namelist() if n.startswith("classes") and n.endswith(".dex")]
    except Exception as e:
        print(f"verify-apk-keys: cannot read {a.apk}: {e.__class__.__name__}", file=sys.stderr); return 1
    if not dexes:
        print("verify-apk-keys: the APK has no classes.dex", file=sys.stderr); return 1
    bad = [name for name, needle in wants.items() if not any(needle in d for d in dexes)]
    for name in bad:
        print(f"verify-apk-keys: REFUSED: the APK does not embed the expected {name}", file=sys.stderr)
    if bad:
        return 1
    print("verify-apk-keys: ok (" + ", ".join(wants) + " found in the APK)")
    return 0


sys.exit(main())
