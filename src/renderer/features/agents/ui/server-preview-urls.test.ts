import { describe, expect, it } from "vitest"
import { proxiedPreviewUrl, rememberServerPreviewOrigin, serverPreviewPort, toLogicalPreviewUrl } from "./server-preview-urls"

describe("server preview addresses", () => {
  it("on the Mac the proxy is an origin of its own per port", () => {
    expect(proxiedPreviewUrl("http://localhost:3000/a/b?x=1#h", "http://127.0.0.1:41234")).toBe("http://127.0.0.1:41234/a/b?x=1#h")
    expect(proxiedPreviewUrl("http://localhost:3000", "http://127.0.0.1:41234/")).toBe("http://127.0.0.1:41234/")
    rememberServerPreviewOrigin("http://127.0.0.1:41234", 3000)
    expect(toLogicalPreviewUrl("http://127.0.0.1:41234/a/b?x=1#h")).toBe("http://localhost:3000/a/b?x=1#h")
    expect(toLogicalPreviewUrl("http://127.0.0.1:41234")).toBe("http://localhost:3000/")
    expect(toLogicalPreviewUrl("https://example.com/x")).toBe("https://example.com/x")
  })

  it("in the web build the proxy is a path of Gora's own origin and keeps its prefix", () => {
    const base = "https://gora.example/preview-t/TK/3111"
    expect(proxiedPreviewUrl("http://localhost:3111/about?x=1", base)).toBe("https://gora.example/preview-t/TK/3111/about?x=1")
    expect(proxiedPreviewUrl("http://localhost:3111", base)).toBe("https://gora.example/preview-t/TK/3111/")
    expect(proxiedPreviewUrl("http://localhost:3111/", `${base}/`)).toBe("https://gora.example/preview-t/TK/3111/")
  })

  it("two ports on the same origin do not collide, and Gora's own pages are not mistaken for a preview", () => {
    rememberServerPreviewOrigin("https://gora.example/preview-t/TK/3111", 3111)
    rememberServerPreviewOrigin("https://gora.example/preview-t/TK2/4222", 4222)
    expect(toLogicalPreviewUrl("https://gora.example/preview-t/TK/3111/a?b=2")).toBe("http://localhost:3111/a?b=2")
    expect(toLogicalPreviewUrl("https://gora.example/preview-t/TK2/4222/")).toBe("http://localhost:4222/")
    expect(toLogicalPreviewUrl("https://gora.example/preview-t/TK/3111")).toBe("http://localhost:3111/")
    expect(toLogicalPreviewUrl("https://gora.example/app/")).toBe("https://gora.example/app/")
    // A sibling path that merely starts with the same characters is another page.
    expect(toLogicalPreviewUrl("https://gora.example/preview-t/TK/31119/x")).toBe("https://gora.example/preview-t/TK/31119/x")
  })

  it("finds the server port of a logical address", () => {
    expect(serverPreviewPort("http://localhost:3111/x")).toBe(3111)
    expect(serverPreviewPort("https://localhost:3111/x")).toBeNull()
    expect(serverPreviewPort("http://example.com:3111")).toBeNull()
  })
})
