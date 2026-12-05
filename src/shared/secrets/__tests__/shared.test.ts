import { describe, expect, it } from "vitest"
import vectors from "../__fixtures__/detect-vectors.json"
import { detectPaste, detectSecrets, suggestName } from "../detect"
import { canonicalizeTokens, formatToken, isReservedName, isValidSecretName, parseTokens } from "../token"
import { createRedactor } from "../redact"

describe("detector vectors", () => {
  for (const v of vectors as { text: string; expect: null | { kind: string; name: string; value: string }[] }[]) {
    it(`${v.expect ? "detects" : "ignores"} ${JSON.stringify(v.text.slice(0, 40))}`, () => {
      const got = detectSecrets(v.text, { genericWhole: true }).map(d => ({ kind: d.kind, name: d.suggestedName, value: d.value }))
      if (v.expect === null) expect(got).toEqual([])
      else expect(got).toEqual(v.expect)
    })
  }
  it("range covers only the key", () => {
    const text = "use key sk-ant-api03-Zk3Qm9vTx2LpR7sWb4NcY8dHf1 please"
    const d = detectPaste(text)!
    expect(text.slice(d.start, d.end)).toBe(d.value)
    expect(d.start).toBe(8)
  })
  it("dedupes names", () => {
    expect(suggestName("openai", new Set(["OPENAI_API_KEY"]))).toBe("OPENAI_API_KEY_2")
    expect(suggestName("openai", new Set(["OPENAI_API_KEY", "OPENAI_API_KEY_2"]))).toBe("OPENAI_API_KEY_3")
  })
  it("generic never fires inside a larger text without genericWhole", () => {
    expect(detectSecrets("Zk3Qm9vTx2LpR7sWb4NcY8dHf1aE")).toEqual([])
  })
  it("assignment replaces only the value", () => {
    const t = "FOO_TOKEN='abcd1234efgh5678'"
    const d = detectSecrets(t)[0]!
    expect(d.value).toBe("abcd1234efgh5678")
    expect(t.slice(0, d.start) + "X" + t.slice(d.end)).toBe("FOO_TOKEN='X'")
  })
})

describe("tokens", () => {
  it("validates and reserves names", () => {
    expect(isValidSecretName("OPENAI_API_KEY")).toBe(true)
    expect(isValidSecretName("a")).toBe(false)
    expect(isValidSecretName("1ABC")).toBe(false)
    for (const n of ["PATH", "HOME", "DOCKER_HOST", "NODE_OPTIONS", "LD_PRELOAD", "GORA_X"]) expect(isReservedName(n)).toBe(true)
    expect(isReservedName("OPENAI_API_KEY")).toBe(false)
  })
  it("parses both forms and canonicalizes", () => {
    const t = `a {{secret:FOO_KEY}} b @[secret:BAR_KEY] {{secret:bad}}`
    expect(parseTokens(t).map(m => m.name)).toEqual(["FOO_KEY", "BAR_KEY"])
    expect(canonicalizeTokens(t)).toBe("a {{secret:FOO_KEY}} b {{secret:BAR_KEY}} {{secret:bad}}")
    expect(formatToken("X1")).toBe("{{secret:X1}}")
  })
})

describe("redactor", () => {
  const value = "sk-ant-api03-Zk3Qm9vTx2LpR7sWb4NcY8dHf1"
  const r = createRedactor([{ name: "ANT", value }, { name: "SHORT", value: "abc" }])
  it("redacts raw, url, json, base64 variants and embeddings", () => {
    expect(r.redact(`x ${value} y`)).toBe("x [secret:ANT] y")
    expect(r.redact(encodeURIComponent(`a b${value}`))).not.toContain("Zk3Qm9")
    const v2 = createRedactor([{ name: "P", value: "pa ss/word+1234" }])
    expect(v2.redact(encodeURIComponent("pa ss/word+1234"))).toBe("[secret:P]")
    expect(v2.redact("pa+ss%2Fword%2B1234")).toBe("[secret:P]")
    expect(v2.redact(JSON.stringify({ k: 'q"uo\\te-12345' }))).toContain('"q')
    const v3 = createRedactor([{ name: "Q", value: 'q"uo\\te-12345' }])
    expect(v3.redact(JSON.stringify({ k: 'q"uo\\te-12345' }))).toBe('{"k":"[secret:Q]"}')
    for (const prefix of ["", "a", "ab", "user:"]) {
      const enc = Buffer.from(prefix + value).toString("base64")
      expect(r.redact(`Basic ${enc}`)).not.toContain(enc.slice(8, 30))
      expect(r.redact(`Basic ${enc}`)).toContain("[secret:ANT]")
      const url = Buffer.from(prefix + value).toString("base64url")
      expect(r.redact(url)).toContain("[secret:ANT]")
    }
  })
  it("ignores short values", () => {
    expect(r.redact("abc abc")).toBe("abc abc")
  })
  it("redactDeep walks objects and arrays without mutating", () => {
    const o = { a: [value, { b: `k=${value}` }], n: 3 }
    const out = r.redactDeep(o)
    expect(JSON.stringify(out)).not.toContain(value)
    expect(o.a[0]).toBe(value)
    expect(out.n).toBe(3)
  })
  it("stream redacts a secret split across chunks", () => {
    for (let cut = 1; cut < value.length; cut += 5) {
      const s = r.stream()
      const text = `before ${value} after`
      const i = 7 + cut
      const out = s.push(text.slice(0, i)) + s.push(text.slice(i)) + s.flush()
      expect(out).toBe("before [secret:ANT] after")
    }
  })
  it("empty redactor is a no-op", () => {
    const n = createRedactor([])
    expect(n.redact("x")).toBe("x")
    expect(n.stream().push("x")).toBe("x")
  })
})
