#!/usr/bin/env python3
"""Tests for gora-pair-helper with the gora-server consume call and filesystem
mocked. Run: python3 deploy/host/test_pair_helper.py  (also pytest-collectable)."""
import base64
import importlib.util
import json
import os
import struct
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("gora_pair_helper", os.path.join(HERE, "gora-pair-helper.py"))
H = importlib.util.module_from_spec(spec)
spec.loader.exec_module(H)

UID = 999


def mkkey(key_type="ssh-ed25519", comment=None):
    """A syntactically valid OpenSSH public key line whose blob names key_type."""
    name = key_type.encode("ascii")
    raw = struct.pack(">I", len(name)) + name + b"\x00" * 32
    blob = base64.b64encode(raw).decode("ascii")
    line = "%s %s" % (key_type, blob)
    if comment:
        line += " " + comment
    return line


ED25519 = mkkey("ssh-ed25519", "phone@example")
ECDSA = mkkey("ecdsa-sha2-nistp256")
RSA = mkkey("ssh-rsa")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ak = os.path.join(self.tmp.name, "authorized_keys")
        self.consume_calls = []
        self.consume_result = (True, "srv-1")
        self.now_value = 1_000_000

        def consume(code):
            self.consume_calls.append(code)
            return self.consume_result

        self.cfg = dict(
            H.DEFAULT_CONFIG,
            allowed_uid=UID,
            authorized_keys=self.ak,
            tunnel_user="",  # skip chown in tests
            pair_secret="unused-in-tests",
            key_ttl_seconds=3600,
        )
        self.h = H.Helper(self.cfg, consume=consume, now=lambda: self.now_value)

    def tearDown(self):
        self.tmp.cleanup()

    def read_ak(self):
        if not os.path.exists(self.ak):
            return []
        with open(self.ak, "r", encoding="utf-8") as f:
            return f.read().splitlines()


class KeyValidationTests(unittest.TestCase):
    def test_accepts_supported_types(self):
        for line in (ED25519, ECDSA, RSA):
            got = H.validate_public_key(line)
            # Comment is discarded: only "<type> <blob>" survives.
            self.assertEqual(got, " ".join(line.split()[:2]))

    def test_rejects_bad_keys(self):
        bad = [
            "",
            "ssh-rsa",                                   # no blob
            "ssh-dss " + ED25519.split()[1],             # unsupported type
            'command="x" ' + ED25519,                    # option prefix
            'restrict ' + ED25519,                       # option prefix
            ED25519 + "\n" + ED25519,                    # two lines
            ED25519 + "\r",                              # CR injection
            "ssh-rsa " + ED25519.split()[1],             # type/blob mismatch
            "ssh-ed25519 not*base64!!",                  # bad base64 charset
            "ssh-ed25519 " + "A" * 4100,                 # too long
            ED25519 + " \x01control",                    # control char in comment
        ]
        for value in bad:
            with self.assertRaises(H.ApiError, msg=repr(value)):
                H.validate_public_key(value)

    def test_rejects_non_string(self):
        for value in (None, 123, ["x"]):
            with self.assertRaises(H.ApiError):
                H.validate_public_key(value)

    def test_label_validation(self):
        self.assertEqual(H.validate_label(None), "")
        self.assertEqual(H.validate_label("  Phone  "), "Phone")
        self.assertEqual(len(H.validate_label("x" * 200)), H.LABEL_MAX)
        with self.assertRaises(H.ApiError):
            H.validate_label("bad\nlabel")


class AuthorizeTests(Base):
    def test_authorize_writes_restricted_expiring_line(self):
        out = self.h.authorize({"pairCode": "code-1", "phonePublicKey": ED25519, "deviceLabel": "My Phone"})
        self.assertTrue(out["ok"])
        self.assertRegex(out["deviceKeyId"], r"^[0-9a-f]{32}$")
        self.assertEqual(self.consume_calls, ["code-1"])
        lines = self.read_ak()
        self.assertEqual(len(lines), 1)
        line = lines[0]
        # `restrict` disables forwarding unless `port-forwarding` re-enables it;
        # without it permitopen allows nothing and the phone's tunnel is refused.
        self.assertTrue(line.startswith('restrict,port-forwarding,permitopen="127.0.0.1:4820",permitlisten="127.0.0.1:1",no-pty '))
        self.assertIn("ssh-ed25519 ", line)
        self.assertIn("gora-phone:" + out["deviceKeyId"], line)
        self.assertIn("exp=%d" % (self.now_value + 3600), line)
        self.assertIn("added=%d" % self.now_value, line)
        # The phone's own comment never reaches the file.
        self.assertNotIn("phone@example", line)

    def test_no_write_when_code_refused(self):
        self.consume_result = (False, "invalid_pair_code")
        out = self.h.authorize({"pairCode": "bad", "phonePublicKey": ED25519, "deviceLabel": "x"})
        self.assertEqual(out, {"ok": False, "reason": "invalid_pair_code"})
        self.assertEqual(self.read_ak(), [])

    def test_malformed_key_never_spends_a_code(self):
        with self.assertRaises(H.ApiError):
            self.h.authorize({"pairCode": "code-1", "phonePublicKey": "command=x " + ED25519})
        self.assertEqual(self.consume_calls, [])  # consume never called
        self.assertEqual(self.read_ak(), [])

    def test_list_and_revoke(self):
        a = self.h.authorize({"pairCode": "c1", "phonePublicKey": ED25519, "deviceLabel": "Alpha"})
        b = self.h.authorize({"pairCode": "c2", "phonePublicKey": ECDSA, "deviceLabel": "Beta"})
        listed = self.h.list_keys()["devices"]
        self.assertEqual({d["deviceKeyId"] for d in listed}, {a["deviceKeyId"], b["deviceKeyId"]})
        labels = {d["label"] for d in listed}
        self.assertEqual(labels, {"Alpha", "Beta"})
        removed = self.h.revoke({"deviceKeyId": a["deviceKeyId"]})
        self.assertEqual(removed, {"ok": True, "removed": 1})
        remaining = self.h.list_keys()["devices"]
        self.assertEqual([d["deviceKeyId"] for d in remaining], [b["deviceKeyId"]])

    def test_revoke_rejects_bad_id(self):
        # Called directly it raises; dispatch turns that into {"ok": False, ...}.
        with self.assertRaises(H.ApiError):
            self.h.revoke({"deviceKeyId": "nope"})
        out = self.h.dispatch(json.dumps({"op": "revoke", "deviceKeyId": "nope"}).encode(), UID)
        self.assertEqual(out["ok"], False)

    def test_reaper_drops_expired(self):
        self.h.authorize({"pairCode": "c1", "phonePublicKey": ED25519, "deviceLabel": "Old"})
        self.now_value += 3601  # past key_ttl
        reaped = self.h.reap()
        self.assertEqual(reaped["removed"], 1)
        self.assertEqual(self.read_ak(), [])

    def test_foreign_authorized_keys_lines_are_preserved(self):
        # A pre-existing non-gora line (e.g. another admin key) must survive.
        with open(self.ak, "w", encoding="utf-8") as f:
            f.write("ssh-ed25519 AAAAsomeadminkey admin@host\n")
        self.h.authorize({"pairCode": "c1", "phonePublicKey": ED25519, "deviceLabel": "P"})
        lines = self.read_ak()
        self.assertEqual(len(lines), 2)
        self.assertIn("admin@host", lines[0])
        # Reaping must not touch the foreign line.
        self.now_value += 3601
        self.h.reap()
        self.assertEqual(self.read_ak(), ["ssh-ed25519 AAAAsomeadminkey admin@host"])


class DispatchTests(Base):
    def call(self, body, uid=UID):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        return self.h.dispatch(raw, uid)

    def test_wrong_uid_forbidden_and_no_write(self):
        out = self.call({"op": "authorize", "pairCode": "c", "phonePublicKey": ED25519}, uid=1000)
        self.assertEqual(out, {"ok": False, "reason": "forbidden"})
        self.assertEqual(self.consume_calls, [])
        self.assertEqual(self.read_ak(), [])

    def test_unknown_op_and_bad_json(self):
        self.assertEqual(self.call({"op": "nope"})["reason"], "unknown op")
        self.assertEqual(self.call(b"{not json")["reason"], "invalid JSON")
        self.assertEqual(self.call(b"[]")["reason"], "request must be a JSON object")

    def test_too_large(self):
        self.assertEqual(self.call(b"x" * (H.MAX_BODY + 1))["reason"], "request too large")

    def test_authorize_via_dispatch(self):
        out = self.call({"op": "authorize", "pairCode": "c", "phonePublicKey": ED25519, "deviceLabel": "D"})
        self.assertTrue(out["ok"])
        self.assertEqual(len(self.read_ak()), 1)

    def test_list_and_revoke_not_exposed_over_socket(self):
        # The shared enroll key must never enumerate or revoke other devices.
        self.call({"op": "authorize", "pairCode": "c", "phonePublicKey": ED25519, "deviceLabel": "D"})
        self.assertFalse(self.call({"op": "list"})["ok"])
        self.assertFalse(self.call({"op": "revoke", "deviceKeyId": "0" * 32})["ok"])
        # Host-root admin methods still work when called directly (not via socket).
        self.assertEqual(len(self.h.list_keys()["devices"]), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
