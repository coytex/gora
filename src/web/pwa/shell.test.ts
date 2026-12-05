import { describe, expect, it } from "vitest"
import { CRITICAL_BROTLI_BUDGET, analyzeBundle, budgetViolations, criticalFiles, type ChunkInfo } from "./shell"
import { detectInstallMode, dismissedRecently, INSTALL_DISMISS_MS } from "./install"

const chunk = (file: string, extra: Partial<ChunkInfo> = {}): ChunkInfo => ({
  file, isEntry: false, imports: [], dynamicImports: [], css: [], bytes: 1000, brotli: 300, packages: {}, ...extra,
})

describe("critical set", () => {
  const chunks = [
    chunk("index.js", { isEntry: true, imports: ["vendor.js"], dynamicImports: ["main.js", "trpc.js"], css: ["index.css"] }),
    chunk("vendor.js"),
    chunk("main.js", { dynamicImports: ["app.js"] }),
    chunk("trpc.js"),
    chunk("app.js", { dynamicImports: ["monaco.js"], boot: true }),
    chunk("monaco.js", { packages: { "monaco-editor": 9_000_000 }, bytes: 9_000_000 }),
  ]
  it("is the entry, its boot dynamic imports and their static closure, not lazy chunks", () => {
    expect([...criticalFiles(chunks)].sort()).toEqual(["app.js", "index.js", "main.js", "trpc.js", "vendor.js"])
  })
  it("passes the budget when heavy packages are lazy", () => {
    const analysis = analyzeBundle(chunks)
    expect(analysis.criticalBrotli).toBe(1500)
    expect(analysis.largestLazy[0]!.file).toBe("monaco.js")
    expect(budgetViolations(analysis)).toEqual([])
  })
  it("fails when Monaco is statically reachable from the entry", () => {
    const bad = chunks.map((c) => (c.file === "app.js" ? { ...c, imports: ["monaco.js"] } : c))
    const violations = budgetViolations(analyzeBundle(bad))
    expect(violations.some((v) => v.includes("monaco-editor"))).toBe(true)
  })
  it("fails when the critical brotli size is over budget", () => {
    const fat = chunks.map((c) => (c.file === "app.js" ? { ...c, brotli: CRITICAL_BROTLI_BUDGET + 1 } : c))
    expect(budgetViolations(analyzeBundle(fat))[0]).toContain("budget")
  })
})

describe("install offer", () => {
  const ios = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148", platform: "iPhone", maxTouchPoints: 5 }
  const desktop = { userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120", platform: "MacIntel", maxTouchPoints: 0 }
  it("shows nothing when already installed", () => {
    expect(detectInstallMode({ ...ios, standalone: true, hasPrompt: false })).toBe("none")
    expect(detectInstallMode({ ...desktop, standalone: true, hasPrompt: true })).toBe("none")
  })
  it("uses the browser prompt when there is one, the iOS hint on iPhone and iPad, nothing on desktop Safari", () => {
    expect(detectInstallMode({ ...desktop, standalone: false, hasPrompt: true })).toBe("prompt")
    expect(detectInstallMode({ ...ios, standalone: false, hasPrompt: false })).toBe("ios")
    expect(detectInstallMode({ ...desktop, platform: "MacIntel", maxTouchPoints: 5, standalone: false, hasPrompt: false })).toBe("ios")
    expect(detectInstallMode({ ...desktop, standalone: false, hasPrompt: false })).toBe("none")
  })
  it("stays quiet for 30 days after a dismissal", () => {
    const now = 1_000_000_000_000
    expect(dismissedRecently(null, now)).toBe(false)
    expect(dismissedRecently(now - 1000, now)).toBe(true)
    expect(dismissedRecently(now - INSTALL_DISMISS_MS - 1, now)).toBe(false)
  })
})
