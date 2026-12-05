import { describe, expect, it } from "vitest"
import { normalizeAddress, prettyAddress, pushHistory } from "../preview-address"

describe("preview address", () => {
  it("normalizes what the owner types", () => {
    expect(normalizeAddress("3000")).toBe("http://localhost:3000")
    expect(normalizeAddress(":5173")).toBe("http://localhost:5173")
    expect(normalizeAddress("localhost:3000")).toBe("http://localhost:3000")
    expect(normalizeAddress("https://example.com/a")).toBe("https://example.com/a")
    expect(normalizeAddress("/pricing", "http://localhost:4321/blog")).toBe("http://localhost:4321/pricing")
    expect(normalizeAddress("  ")).toBe("http://localhost:3000")
    expect(normalizeAddress("", "http://localhost:8080")).toBe("http://localhost:8080")
  })

  it("shortens for display", () => {
    expect(prettyAddress("http://localhost:3000/")).toBe("localhost:3000")
    expect(prettyAddress("http://localhost:3000/a?b=1")).toBe("localhost:3000/a?b=1")
    expect(prettyAddress("not a url")).toBe("not a url")
  })

  it("keeps ten recent addresses, newest first", () => {
    let history: string[] = []
    for (let i = 0; i < 12; i++) history = pushHistory(history, `http://localhost:${3000 + i}`)
    expect(history).toHaveLength(10)
    expect(history[0]).toBe("http://localhost:3011")
    expect(pushHistory(history, "http://localhost:3005")[0]).toBe("http://localhost:3005")
    expect(pushHistory(history, "http://localhost:3005")).toHaveLength(10)
  })
})
