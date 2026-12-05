import { describe, expect, it } from "vitest"
import { filterHeaders, isAgentUrlAllowed, isGuestUrlAllowed, isLoopbackHost, redactText, redactUrl, UrlMapper, windowOpenDecision } from "../urls"

describe("guest and agent addresses", () => {
  it("lets a guest page be on http, https and blank only", () => {
    for (const ok of ["http://localhost:3000/", "https://example.com/a?b=1", "about:blank"]) expect(isGuestUrlAllowed(ok)).toBe(true)
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "gora-asset://abc", "chrome://gpu", "data:text/html,x", "view-source:http://a", "not a url"]) {
      expect(isGuestUrlAllowed(bad)).toBe(false)
    }
  })

  it("loopback is localhost and 127.0.0.1 only", () => {
    expect(isLoopbackHost("localhost")).toBe(true)
    expect(isLoopbackHost("127.0.0.1")).toBe(true)
    expect(isLoopbackHost("0.0.0.0")).toBe(false)
    expect(isLoopbackHost("[::1]")).toBe(false)
    expect(isLoopbackHost("localhost.evil.com")).toBe(false)
  })

  it("an agent may open only the project's ports on loopback", () => {
    const ports = new Set([5173, 5300])
    expect(isAgentUrlAllowed("http://localhost:5173/x", ports)).toBe(true)
    expect(isAgentUrlAllowed("http://127.0.0.1:5300", ports)).toBe(true)
    expect(isAgentUrlAllowed("http://localhost:8080", ports)).toBe(false)
    expect(isAgentUrlAllowed("http://localhost", ports)).toBe(false)
    expect(isAgentUrlAllowed("https://example.com:5173", ports)).toBe(false)
    expect(isAgentUrlAllowed("file:///x", ports)).toBe(false)
    expect(isAgentUrlAllowed("http://0.0.0.0:5173", ports)).toBe(false)
  })

  it("decides what window.open does", () => {
    expect(windowOpenDecision("http://localhost:3000/a")).toBe("same-tab")
    expect(windowOpenDecision("http://127.0.0.1:41000/")).toBe("same-tab")
    expect(windowOpenDecision("https://github.com/x")).toBe("confirm-external")
    expect(windowOpenDecision("javascript:alert(1)")).toBe("deny")
    expect(windowOpenDecision("file:///x")).toBe("deny")
    expect(windowOpenDecision("")).toBe("deny")
  })
})

describe("what is removed before a log", () => {
  it("masks token-like query values and credentials", () => {
    const out = redactUrl("http://user:pw@localhost:3000/cb?token=abc&code=1&page=2&api_key=k&Sig=s&session_id=7")
    expect(out).not.toContain("abc")
    expect(out).not.toContain("user:pw")
    expect(out).not.toContain("api_key=k")
    expect(out).toContain("page=2")
    expect(out).toContain("token=***")
    expect(out).toContain("code=***")
  })

  it("masks OAuth-style fragments and leaves other fragments", () => {
    expect(redactUrl("http://localhost:3000/#access_token=secret&state=x")).not.toContain("secret")
    expect(redactUrl("http://localhost:3000/docs#section-2")).toBe("http://localhost:3000/docs#section-2")
  })

  it("leaves non-http values alone and redacts addresses inside free text", () => {
    expect(redactUrl("data:text/plain,hello")).toBe("data:text/plain,hello")
    const text = redactText("GET http://localhost:3000/a?token=xyz failed (see https://x.dev/?key=abc&q=1)")
    expect(text).not.toContain("xyz")
    expect(text).not.toContain("key=abc")
    expect(text).toContain("q=1")
  })

  it("keeps an allowlist of response headers and never the credential ones", () => {
    const out = filterHeaders({
      "Content-Type": "text/html",
      "Set-Cookie": "sid=1",
      Authorization: "Bearer x",
      cookie: "a=b",
      "X-Api-Key": "k",
      Location: "http://localhost:3000/next?token=zzz",
      "Content-Length": "12",
      "x-custom": "1",
    })
    expect(Object.keys(out).sort()).toEqual(["content-length", "content-type", "location"])
    expect(out.location).not.toContain("zzz")
    expect(filterHeaders(undefined)).toEqual({})
  })
})

describe("logical and proxy addresses", () => {
  const mapper = new UrlMapper()
  mapper.set("http://127.0.0.1:41234", 5173)

  it("maps the proxy origin to the logical address and back", () => {
    expect(mapper.toLogical("http://127.0.0.1:41234/pricing?a=1#x")).toBe("http://localhost:5173/pricing?a=1#x")
    expect(mapper.toLogical("https://example.com/")).toBe("https://example.com/")
    expect(mapper.toProxy("http://localhost:5173/pricing?a=1")).toBe("http://127.0.0.1:41234/pricing?a=1")
    expect(mapper.toProxy("http://localhost:3000/")).toBe("http://localhost:3000/")
  })

  it("rewrites text and stacks, with no proxy address left", () => {
    const text = mapper.textToLogical("Error at http://127.0.0.1:41234/src/a.js:3\n at http://127.0.0.1:41234/src/b.js:9")
    expect(text).not.toContain("41234")
    expect(text).toContain("http://localhost:5173/src/a.js:3")
  })

  it("does nothing without a proxy", () => {
    const plain = new UrlMapper()
    expect(plain.toLogical("http://127.0.0.1:41234/x")).toBe("http://127.0.0.1:41234/x")
    expect(plain.textToLogical("a")).toBe("a")
    const bad = new UrlMapper()
    bad.set("not a url", 1)
    expect(bad.toProxy("http://localhost:1/")).toBe("http://localhost:1/")
  })
})
