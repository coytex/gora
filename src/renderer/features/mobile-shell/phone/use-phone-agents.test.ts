import { describe, expect, it } from "vitest"
import { strayRunRows } from "./stray-runs"

const owner = new Map([["c1", { id: "p1", name: "Shop" }], ["t1", { id: "p1", name: "Shop" }], ["c2", { id: "p2", name: "Blog" }]])

describe("strayRunRows", () => {
  it("counts a run in the Gora chat (no project) once", () => {
    expect(strayRunRows(["hub", "hub"], new Set(), owner)).toEqual([{ projectId: "", projectName: "Gora", chatId: "hub", chatName: null, state: "work" }])
  })
  it("skips projects the project data already shows as working", () => {
    expect(strayRunRows(["t1", "c2"], new Set(["p1"]), owner).map((r) => r.projectId)).toEqual(["p2"])
  })
  it("gives one row per project for several runs", () => {
    expect(strayRunRows(["c1", "t1"], new Set(), owner)).toHaveLength(1)
  })
})
