import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ resumed: [] as string[] }))
vi.mock("../service", () => ({ getDesignService: () => ({ jobs: { resumeRoot: async (root: string) => { h.resumed.push(root); if (root === "/broken") throw new Error("boom"); return root === "/none" ? 0 : 2 } } }) }))
vi.mock("../../../db", () => ({ getDatabase: () => ({}), projects: {} }))

import { resumeDesignJobsAtBoot } from "../boot"

let root = ""
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "gora-boot-")); h.resumed.length = 0 })
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("resuming generations at server start", () => {
  it("asks every project and counts what restarted; one broken folder does not stop the rest", async () => {
    expect(await resumeDesignJobsAtBoot(() => ["/a", "/broken", "/none", "/b"])).toBe(4)
    expect(h.resumed).toEqual(["/a", "/broken", "/none", "/b"])
    expect(await resumeDesignJobsAtBoot(() => [])).toBe(0)
  })
})
