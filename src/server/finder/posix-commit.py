#!/usr/bin/env python3
"""Samba-cooperating content CAS. No shell, owner data or DB discovery.

Samba must use strict locking=yes and posix locking=yes on the same host
filesystem. Both original and staged inode stay POSIX write-locked across the
rename, so an SMB writer either finishes before the final hash or is denied.
"""
import fcntl
import hashlib
import json
import os
import stat
import sys
import uuid


def run(value):
    root, rel, stage, expected = value["root"], value["relativePath"], value["stageName"], value["expectedVersion"]
    parts = rel.split("/")
    if not os.path.isabs(root) or any(p in ("", ".", "..") or "\\" in p or "\x00" in p for p in parts) or not stage.startswith(".gora-write-") or "/" in stage or "\\" in stage:
        raise ValueError("invalid path")
    descriptors = []
    try:
        parent = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        descriptors.append(parent)
        for part in parts[:-1]:
            parent = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            descriptors.append(parent)
        original = os.open(parts[-1], os.O_RDWR | os.O_NOFOLLOW, dir_fd=parent)
        descriptors.append(original)
        replacement = os.open(stage, os.O_RDWR | os.O_NOFOLLOW, dir_fd=parent)
        descriptors.append(replacement)
        for descriptor in (original, replacement):
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("not a shared regular file")
            fcntl.lockf(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        before = os.fstat(original)
        path_info = os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)
        if (before.st_dev, before.st_ino) != (path_info.st_dev, path_info.st_ino):
            raise ValueError("source replaced")
        digest = hashlib.sha256()
        while True:
            chunk = os.read(original, 1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
        after = os.fstat(original)
        if (before.st_ctime_ns, before.st_mtime_ns, before.st_size) != (after.st_ctime_ns, after.st_mtime_ns, after.st_size):
            raise ValueError("source changed")
        token = f"{before.st_dev}:{before.st_ino}:{before.st_ctime_ns}:{before.st_mtime_ns}:{before.st_size}:{digest.hexdigest()}"
        if hashlib.sha256(token.encode()).hexdigest() != expected:
            raise ValueError("source changed")
        os.fsync(replacement)
        # POSIX locks end when this process closes. A previously opened SMB
        # handle may write the old inode later. Retain a visible name for it
        # before replacement so those later bytes are never an orphaned edit.
        # Retention is deliberate: only the owner may remove conflict copies.
        suffix = parts[-1].encode("utf-8")[:120].decode("utf-8", errors="ignore")
        retained_name = f"Gora-conflict-{uuid.uuid4().hex}--{suffix}"
        os.link(parts[-1], retained_name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        os.fsync(parent)
        os.replace(stage, parts[-1], src_dir_fd=parent, dst_dir_fd=parent)
        os.fsync(parent)
        return retained_name
    finally:
        for descriptor in reversed(descriptors):
            os.close(descriptor)


try:
    request = json.loads(sys.stdin.buffer.read(16385))
    retained = run(request)
    print(json.dumps({"committed": True, "retainedName": retained}, separators=(",", ":")))
except Exception:
    # Never emit paths, file contents or attacker-controlled exception strings.
    print('{"committed":false,"code":"FILE_CONFLICT"}')
    sys.exit(1)
