import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ENTRY_PY, INDEX_HTML } from "../assets"

const dir = join(__dirname, "..", "assets")

describe("device container files", () => {
  it("assets.ts matches entry.py and index.html (run: node scripts/mobile-assets.mjs)", () => {
    expect(ENTRY_PY).toBe(readFileSync(join(dir, "entry.py"), "utf8"))
    expect(INDEX_HTML).toBe(readFileSync(join(dir, "index.html"), "utf8"))
  })
  it("the entry script takes its configuration from GM_* variables and never opens a port beyond the web one", () => {
    expect(ENTRY_PY).toContain("GM_WIDTH")
    expect(ENTRY_PY).toContain('"-localhost"')
    expect(ENTRY_PY).toContain("0.0.0.0:6080")
    expect(ENTRY_PY).not.toMatch(/-nopw.*-listen/)
  })
})
