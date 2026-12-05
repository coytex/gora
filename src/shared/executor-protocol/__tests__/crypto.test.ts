import { generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  canonicalHash, canonicalJson, decodeBase64Url, exportEd25519PublicKey,
  generateEd25519KeyPair, importEd25519PublicKey, signRecord, verifyRecord,
} from "../crypto"

describe("executor canonical JSON", () => {
  it("uses recursive UTF-16 ordering, including numeric keys, and ECMAScript numbers", () => {
    expect(canonicalJson({ "2": 2, "10": 10, z: [{ b: -0, a: 1e30 }], a: 0.002 }))
      .toBe('{"10":10,"2":2,"a":0.002,"z":[{"a":1e+30,"b":0}]}')
    const keys = ["\u20ac", "\r", "\ufb33", "1", "😀", "\u0080", "ö"]
    expect(canonicalJson(Object.fromEntries(keys.map((key) => [key, null]))))
      .toBe('{"\\r":null,"1":null,"\u0080":null,"ö":null,"€":null,"😀":null,"דּ":null}')
  })

  it("preserves Unicode data and array order", () => {
    expect(canonicalHash({ a: [1, 2], b: "é" })).toBe(canonicalHash({ b: "é", a: [1, 2] }))
    expect(canonicalHash("é")).not.toBe(canonicalHash("e\u0301"))
    expect(canonicalHash([1, 2])).not.toBe(canonicalHash([2, 1]))
    expect(canonicalJson("\u000f\n\"\\")).toBe('"\\u000f\\n\\\"\\\\"')
  })

  it.each([NaN, Infinity, -Infinity, undefined, 1n, () => 1, Symbol(), new Date(), Buffer.from("x"), "\ud800", "\udc00", { a: undefined }, [, 1]])("rejects non-JSON or invalid Unicode %#", (value) => {
    expect(() => canonicalJson(value)).toThrow()
  })

  it("rejects cycles and accessors without executing them, but allows shared values", () => {
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic
    expect(() => canonicalJson(cyclic)).toThrow("Cyclic")
    let invoked = false
    const accessor = { get secret() { invoked = true; return "secret" } }
    expect(() => canonicalJson(accessor)).toThrow("accessors")
    expect(invoked).toBe(false)
    const array = [1]; Object.defineProperty(array, "0", { get() { invoked = true } })
    expect(() => canonicalJson(array)).toThrow()
    expect(invoked).toBe(false)
    const shared = { a: 1 }
    expect(canonicalJson([shared, shared])).toBe('[{"a":1},{"a":1}]')
  })
})

describe("Ed25519 signed executor records", () => {
  it("round trips raw public keys and signs canonical data with alg and kid", () => {
    const keys = generateEd25519KeyPair()
    const publicKey = exportEd25519PublicKey(keys.publicKey)
    expect(exportEd25519PublicKey(importEd25519PublicKey(publicKey))).toBe(publicKey)
    expect(exportEd25519PublicKey(keys.privateKey)).toBe(publicKey)
    const record = signRecord({ kind: "example", nested: { b: 2, a: 1 } }, keys.privateKey, "srv-owner")
    expect(verifyRecord(record, publicKey, "srv-owner")).toBe(true)
    expect(verifyRecord({ ...record, nested: { a: 1, b: 2 } }, keys.publicKey, "srv-owner")).toBe(true)
    expect(verifyRecord(record, keys.publicKey, "srv-other")).toBe(false)
    expect(verifyRecord({ ...record, kind: "tampered" }, keys.publicKey, "srv-owner")).toBe(false)
    expect(verifyRecord({ ...record, kid: "srv-other" }, keys.publicKey, "srv-other")).toBe(false)
    expect(verifyRecord({ ...record, alg: "none" }, keys.publicKey, "srv-owner")).toBe(false)
    expect(verifyRecord(record, generateEd25519KeyPair().publicKey, "srv-owner")).toBe(false)
    expect(verifyRecord({ ...record, signature: record.signature + "=" }, keys.publicKey, "srv-owner")).toBe(false)
  })

  it("rejects wrong key algorithms and malformed records", () => {
    const wrong = generateKeyPairSync("x25519")
    expect(() => signRecord({}, wrong.privateKey, "srv")).toThrow("Ed25519")
    expect(() => exportEd25519PublicKey(wrong.publicKey)).toThrow()
    expect(verifyRecord(null, wrong.publicKey, "srv")).toBe(false)
    expect(verifyRecord({ alg: "Ed25519", kid: "srv", signature: "bad" }, wrong.publicKey, "srv")).toBe(false)
    expect(() => decodeBase64Url("A", 1)).toThrow()
    expect(() => decodeBase64Url("AB", 1)).toThrow()
  })

  it("rejects accessor records before signing or verification can invoke them", () => {
    const keys = generateEd25519KeyPair()
    let invoked = false
    const input = { get data() { invoked = true; return "secret" } }
    expect(() => signRecord(input, keys.privateKey, "srv")).toThrow("accessors")
    expect(verifyRecord(input, keys.publicKey, "srv")).toBe(false)
    expect(invoked).toBe(false)
  })
})
