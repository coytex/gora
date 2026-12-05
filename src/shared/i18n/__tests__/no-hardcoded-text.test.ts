/**
 * No source tree has hard-coded interface text: every visible string comes
 * from the language packs. Text that is not UI (a regex over Russian input, a
 * prompt for a model, data matched against stored values) is marked
 * `i18n-ignore` with a reason.
 */
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const SCANNED = ["src/renderer", "src/main", "src/server", "src/shared", "src/preload"]

describe("interface text", () => {
  it("lives in the language packs, not in the code (" + SCANNED.join(", ") + ")", () => {
    const root = join(__dirname, "../../../..")
    let output = ""
    try {
      output = execFileSync(process.execPath, ["scripts/i18n-scan.mjs", ...SCANNED], { cwd: root, encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } })
    } catch (error) {
      output = String((error as { stdout?: string }).stdout ?? error)
    }
    expect(output.trim().split("\n").pop()).toBe("0 hard-coded strings")
  }, 90_000)
})
