import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

// Spec section 5: the window minimum goes from 600×600 to 720×600, so level C («Чат | Панель») keeps 400 px for the
// chat and half of a 1440 screen still fits. Source-level: the window module needs Electron to run.
describe("main window minimum size", () => {
  const source = readFileSync(resolve(__dirname, "../main.ts"), "utf8")

  it("is 720×600", () => {
    expect(source).toMatch(/minWidth:\s*720,/)
    expect(source).toMatch(/minHeight:\s*600,/)
    expect(source).not.toMatch(/minWidth:\s*600,/)
  })
})
