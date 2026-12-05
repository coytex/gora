import { describe, expect, it } from "vitest"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { LAZY_SEAMS } from "./lazy-seams"

const root = join(__dirname, "../../..")

describe("lazy seams", () => {
  it("every seam points at files that exist", () => {
    for (const seam of LAZY_SEAMS) {
      expect(existsSync(join(root, seam.importer)), seam.importer).toBe(true)
      expect(["", ".ts", ".tsx"].some((ext) => existsSync(join(root, seam.target + ext))), seam.target).toBe(true)
      expect(existsSync(join(root, seam.replacement)), seam.replacement).toBe(true)
    }
  })
})
