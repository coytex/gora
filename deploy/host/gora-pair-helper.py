#!/usr/bin/env python3
"""gora-pair-helper: authorizes a phone's SSH key for the gora-tunnel account.

Newline-delimited JSON over an AF_UNIX socket (/run/gora-pair-helper/sock,
0600, owned by the gora-enroll user). The only caller is the `gora-enroll`
forced command (see gora-enroll), which SSHes in as the app-embedded
enrollment key and forwards one request line. Every connection is additionally
checked with SO_PEERCRED and refused unless the peer uid equals `allowed_uid`.

On `authorize`, the helper first asks gora-server to validate+consume the
one-time pair code (POST /internal/pair/consume, loopback + shared secret).
Only on `ok` does it append the phone's public key to gora-tunnel's
authorized_keys as a restricted, forward-only, expiring entry:

    restrict,port-forwarding,permitopen="127.0.0.1:4820",permitlisten="127.0.0.1:1",no-pty <key> gora-phone:<id> exp=<epoch> added=<epoch> label=<b64url>

The phone-supplied key is re-emitted as `<type> <blob>` only — its own comment
and any option prefix are discarded, so nothing the phone sends can inject an
option, a second key, or a newline into authorized_keys. A bad/spent/expired
code writes nothing. `list`/`revoke` manage the installed phone keys and a
reaper drops entries whose `exp` has passed.

Design: openspec/changes/add-phone-pairing/design.md section 3. The embedded
enrollment key grants nothing but the forced command, and is useless without
an unspent, unexpired pair code.
"""
import base64
import json
import os
import re
import socket
import socketserver
import struct
import sys
import threading
import time
import urllib.error
import urllib.request

VERSION = "1.0.0"
MAX_BODY = 16 * 1024

# Key types Android Keystore / common SSH stacks produce. No options accepted:
# the first field MUST be one of these, which rejects any `command=`, env, or
# permit*/no-* option prefix.
KEY_TYPES = (
    "ssh-ed25519",
    "ssh-rsa",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
)
_KEY_TYPE_ALT = "|".join(re.escape(t) for t in KEY_TYPES)
# One well-formed line: <type> <base64 blob> [<comment>]. No CR/LF (the whole
# value is matched with re.fullmatch against a single line), single spaces only.
SSH_KEY_RE = re.compile(
    r"^(?P<type>" + _KEY_TYPE_ALT + r") (?P<blob>[A-Za-z0-9+/]{32,2048}={0,3})(?: [\x20-\x7e]{1,128})?$"
)
DEVICE_ID_RE = re.compile(r"^[0-9a-f]{32}$")
LABEL_MAX = 64
# Comment token the reaper/list parse. The design's canonical tokens are
# `gora-phone:<id>` and `exp=<epoch>`; `added=` and `label=` are added so `list`
# can report them (the design's list output includes label and added).
COMMENT_RE = re.compile(
    r"gora-phone:(?P<id>[0-9a-f]{32})(?:\s+exp=(?P<exp>\d+))?(?:\s+added=(?P<added>\d+))?(?:\s+label=(?P<label>[A-Za-z0-9_-]*))?"
)

DEFAULT_CONFIG = {
    "allowed_uid": None,  # resolved from allowed_user at serve() time
    "allowed_user": "gora-enroll",
    "socket_path": "/run/gora-pair-helper/sock",
    "tunnel_user": "gora-tunnel",
    "authorized_keys": "/home/gora-tunnel/.ssh/authorized_keys",
    "permit_open": "127.0.0.1:4820",
    "gora_server_url": "http://127.0.0.1:4820",
    "pair_secret": "",          # injected by compose/install (or via pair_secret_file)
    "pair_secret_file": "",     # optional path read at startup
    "key_ttl_seconds": 90 * 24 * 3600,
    "consume_timeout_seconds": 10,
}


class ApiError(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def load_config(path):
    cfg = dict(DEFAULT_CONFIG)
    if path and os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise ValueError("config must be a JSON object")
        for k, v in data.items():
            if k in DEFAULT_CONFIG:
                cfg[k] = v
    env_secret = os.environ.get("GORA_PAIR_INTERNAL_SECRET")
    if env_secret:
        cfg["pair_secret"] = env_secret
    if not cfg["pair_secret"] and cfg.get("pair_secret_file") and os.path.exists(cfg["pair_secret_file"]):
        with open(cfg["pair_secret_file"], "r", encoding="utf-8") as f:
            cfg["pair_secret"] = f.read().strip()
    return cfg


def peer_uid_of(sock):
    creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
    _pid, uid, _gid = struct.unpack("3i", creds)
    return uid


def _b64url(text):
    return base64.urlsafe_b64encode(text.encode("utf-8")).decode("ascii").rstrip("=")


def _b64url_decode(text):
    pad = "=" * ((4 - len(text) % 4) % 4)
    try:
        return base64.urlsafe_b64decode(text + pad).decode("utf-8", "replace")
    except Exception:
        return ""


def validate_public_key(value):
    """Return `<type> <blob>` for one well-formed OpenSSH public key, else raise.

    Rejects multi-line input, option prefixes, a second key, and any character
    outside a single printable line. The caller re-emits ONLY the returned
    `<type> <blob>` with its own comment, so the phone cannot influence the
    options or comment of the authorized_keys entry.
    """
    if not isinstance(value, str):
        raise ApiError("phonePublicKey must be a string")
    if len(value) > 4096:
        raise ApiError("phonePublicKey is too long")
    # Any CR/LF (or other control char) means more than one line / injection.
    if "\n" in value or "\r" in value or "\t" in value:
        raise ApiError("phonePublicKey must be a single line")
    value = value.strip()
    m = SSH_KEY_RE.fullmatch(value)
    if not m:
        raise ApiError("phonePublicKey must be one well-formed OpenSSH key line")
    # The base64 blob must decode and its first field must name the key type,
    # which stops a valid-looking blob of the wrong type.
    blob = m.group("blob")
    try:
        raw = base64.b64decode(blob, validate=True)
    except Exception:
        raise ApiError("phonePublicKey blob is not valid base64")
    if len(raw) < 4:
        raise ApiError("phonePublicKey blob is too short")
    name_len = int.from_bytes(raw[0:4], "big")
    if name_len <= 0 or name_len > len(raw) - 4:
        raise ApiError("phonePublicKey blob is malformed")
    if raw[4:4 + name_len].decode("ascii", "replace") != m.group("type"):
        raise ApiError("phonePublicKey type does not match its blob")
    return "%s %s" % (m.group("type"), blob)


def validate_label(value):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ApiError("deviceLabel must be a string")
    label = value.strip()
    if len(label) > LABEL_MAX:
        label = label[:LABEL_MAX]
    # Keep only a safe printable subset; the stored form is base64url anyway.
    if any(ord(c) < 0x20 or ord(c) == 0x7f for c in label):
        raise ApiError("deviceLabel has control characters")
    return label


def _real_consume(cfg, pair_code):
    """Ask gora-server to validate+consume the pair code. Returns (ok, serverId|reason)."""
    url = cfg["gora_server_url"].rstrip("/") + "/internal/pair/consume"
    data = json.dumps({"pairCode": pair_code}).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("X-Gora-Pair-Secret", cfg["pair_secret"])
    try:
        with urllib.request.urlopen(req, timeout=float(cfg["consume_timeout_seconds"])) as resp:
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        try:
            body = json.loads(e.read().decode("utf-8"))
        except Exception:
            body = {}
        return False, body.get("reason") or ("http_%d" % e.code)
    except Exception:
        return False, "gora_server_unreachable"
    if isinstance(body, dict) and body.get("ok") is True and isinstance(body.get("serverId"), str):
        return True, body["serverId"]
    return False, (body.get("reason") if isinstance(body, dict) else None) or "refused"


class Helper:
    def __init__(self, cfg, consume=None, now=None):
        self.cfg = cfg
        self._consume = consume or (lambda code: _real_consume(cfg, code))
        self._now = now or (lambda: int(time.time()))
        self._lock = threading.Lock()

    # ------------------------------------------------------------ authorized_keys
    def _read_lines(self):
        path = self.cfg["authorized_keys"]
        if not os.path.exists(path):
            return []
        with open(path, "r", encoding="utf-8") as f:
            return f.read().splitlines()

    def _write_lines(self, lines):
        path = self.cfg["authorized_keys"]
        directory = os.path.dirname(path) or "."
        os.makedirs(directory, exist_ok=True)
        tmp = path + ".tmp.%d" % os.getpid()
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                if lines:
                    f.write("\n".join(lines) + "\n")
                else:
                    f.write("")
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            if os.path.exists(tmp):
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
        # Keep gora-tunnel's ownership and 0600; best-effort when running as root.
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
        self._chown_tunnel(path)

    def _chown_tunnel(self, path):
        try:
            import pwd
            info = pwd.getpwnam(self.cfg["tunnel_user"])
            os.chown(path, info.pw_uid, info.pw_gid)
        except (KeyError, ImportError, PermissionError, OSError):
            pass

    @staticmethod
    def _parse_phone_line(line):
        m = COMMENT_RE.search(line)
        if not m:
            return None
        return {
            "deviceKeyId": m.group("id"),
            "exp": int(m.group("exp")) if m.group("exp") else None,
            "added": int(m.group("added")) if m.group("added") else None,
            "label": _b64url_decode(m.group("label")) if m.group("label") else "",
        }

    def _reap_locked(self):
        """Drop expired gora-phone lines. Returns the kept lines."""
        now = self._now()
        kept = []
        changed = False
        for line in self._read_lines():
            info = self._parse_phone_line(line) if "gora-phone:" in line else None
            if info and info["exp"] is not None and info["exp"] <= now:
                changed = True
                continue
            kept.append(line)
        if changed:
            self._write_lines(kept)
        return kept

    def reap(self):
        with self._lock:
            before = self._read_lines()
            kept = self._reap_locked()
            return {"ok": True, "removed": len(before) - len(kept)}

    # ------------------------------------------------------------ verbs
    def authorize(self, body):
        pair_code = body.get("pairCode")
        if not isinstance(pair_code, str) or not pair_code:
            raise ApiError("pairCode is required")
        # Validate BEFORE consuming, so a malformed key never spends a code.
        key = validate_public_key(body.get("phonePublicKey"))
        label = validate_label(body.get("deviceLabel"))
        ok, info = self._consume(pair_code)
        if not ok:
            # No write on refusal.
            return {"ok": False, "reason": info}
        device_key_id = os.urandom(16).hex()
        now = self._now()
        exp = now + int(self.cfg["key_ttl_seconds"])
        comment = "gora-phone:%s exp=%d added=%d label=%s" % (device_key_id, exp, now, _b64url(label))
        entry = 'restrict,port-forwarding,permitopen="%s",permitlisten="127.0.0.1:1",no-pty %s %s' % (self.cfg["permit_open"], key, comment)
        with self._lock:
            lines = self._reap_locked()
            lines.append(entry)
            self._write_lines(lines)
        return {"ok": True, "deviceKeyId": device_key_id, "serverId": info}

    def list_keys(self):
        with self._lock:
            lines = self._reap_locked()
        out = []
        for line in lines:
            if "gora-phone:" not in line:
                continue
            info = self._parse_phone_line(line)
            if info:
                out.append(info)
        return {"ok": True, "devices": out}

    def revoke(self, body):
        device_key_id = body.get("deviceKeyId")
        if not isinstance(device_key_id, str) or not DEVICE_ID_RE.match(device_key_id):
            raise ApiError("deviceKeyId is invalid")
        with self._lock:
            kept = []
            removed = 0
            for line in self._read_lines():
                info = self._parse_phone_line(line) if "gora-phone:" in line else None
                if info and info["deviceKeyId"] == device_key_id:
                    removed += 1
                    continue
                kept.append(line)
            if removed:
                self._write_lines(kept)
        return {"ok": True, "removed": removed}

    # ------------------------------------------------------------ dispatch
    def dispatch(self, body_bytes, peer_uid):
        """Return a json-able dict. Pure over its inputs; used by the socket server and tests."""
        try:
            allowed = self.cfg.get("allowed_uid")
            if allowed is not None and peer_uid != int(allowed):
                raise ApiError("forbidden")
            if len(body_bytes) > MAX_BODY:
                raise ApiError("request too large")
            try:
                body = json.loads(body_bytes.decode("utf-8")) if body_bytes.strip() else {}
            except (ValueError, UnicodeDecodeError):
                raise ApiError("invalid JSON")
            if not isinstance(body, dict):
                raise ApiError("request must be a JSON object")
            op = body.get("op")
            # The ONLY caller that can reach this socket is the gora-enroll forced
            # command, whose key ships in every app build and is extractable. So the
            # socket exposes only ops that are themselves gated by a server-validated
            # one-time code: `authorize` consumes a pairCode, so it is safe. `list`
            # and `revoke` are NOT so gated, so they are deliberately not reachable
            # here -- an extracted enroll key must not be able to enumerate or revoke
            # other people's devices. They remain host-root admin methods (CLI /
            # import), never socket-reachable. Device disconnect is token-based
            # server-side; stale tunnel keys are forward-only and reaped on expiry.
            if op == "authorize":
                return self.authorize(body)
            if op == "health":
                return {"ok": True, "version": VERSION}
            if op in ("list", "revoke"):
                raise ApiError("op not available over this channel")
            raise ApiError("unknown op")
        except ApiError as e:
            return {"ok": False, "reason": e.reason}
        except Exception as e:  # never leak a traceback to the caller
            sys.stderr.write("internal error: %r\n" % (e,))
            return {"ok": False, "reason": "internal error"}


def make_handler(helper):
    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            try:
                uid = peer_uid_of(self.connection)
            except OSError:
                uid = -1
            allowed = helper.cfg.get("allowed_uid")
            if allowed is not None and uid != int(allowed):
                self.wfile.write(json.dumps({"ok": False, "reason": "forbidden"}).encode("utf-8") + b"\n")
                return
            raw = self.rfile.readline(MAX_BODY + 1)
            if len(raw) > MAX_BODY:
                self.wfile.write(json.dumps({"ok": False, "reason": "request too large"}).encode("utf-8") + b"\n")
                return
            result = helper.dispatch(raw, uid)
            self.wfile.write(json.dumps(result).encode("utf-8") + b"\n")

    return Handler


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True


def _start_reaper(helper, interval=3600):
    def loop():
        while True:
            time.sleep(interval)
            try:
                helper.reap()
            except Exception as e:
                sys.stderr.write("reaper error: %r\n" % (e,))

    t = threading.Thread(target=loop, daemon=True)
    t.start()
    return t


def serve(cfg):
    if cfg.get("allowed_uid") is None:
        try:
            import pwd
            cfg["allowed_uid"] = pwd.getpwnam(cfg["allowed_user"]).pw_uid
        except (KeyError, ImportError):
            sys.stderr.write("warning: could not resolve allowed_user %r; peer-uid check disabled\n" % cfg["allowed_user"])
    if not cfg["pair_secret"]:
        sys.stderr.write("fatal: no pair_secret configured (set GORA_PAIR_INTERNAL_SECRET or pair_secret_file)\n")
        sys.exit(1)
    helper = Helper(cfg)
    path = cfg["socket_path"]
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    old = os.umask(0o177)  # socket 0600
    try:
        srv = UnixServer(path, make_handler(helper))
    finally:
        os.umask(old)
    # Only the enrollment user may reach the socket.
    try:
        if cfg.get("allowed_uid") is not None:
            os.chown(path, int(cfg["allowed_uid"]), -1)
    except (PermissionError, OSError):
        sys.stderr.write("warning: could not chown socket to allowed_uid\n")
    os.chmod(path, 0o600)
    _start_reaper(helper)
    sys.stderr.write("gora-pair-helper %s listening on %s (allowed uid %s)\n" % (VERSION, path, cfg.get("allowed_uid")))
    srv.serve_forever()


def main(argv):
    cfg_path = os.environ.get("GORA_PAIR_HELPER_CONFIG", "/etc/gora-pair-helper/config.json")
    cfg = load_config(cfg_path)
    serve(cfg)


if __name__ == "__main__":
    main(sys.argv)
