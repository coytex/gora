import { describe, expect, it } from "vitest"
import { PREVIEW_RUNNER_PORT_MAX, PREVIEW_RUNNER_PORT_MIN } from "../../../../shared/preview-runner"
import { allocatePort, stablePortOffset } from "../process"

const free = async () => true
const open = { taken: new Set<number>(), reserved: () => false, isFree: free }

describe("a project keeps its preview port", () => {
  it("the same project gets the same port every time", async () => {
    const first = await allocatePort({ ...open, seed: "project-maple" })
    for (let i = 0; i < 5; i += 1) expect(await allocatePort({ ...open, seed: "project-maple" })).toBe(first)
    expect(first).toBeGreaterThanOrEqual(PREVIEW_RUNNER_PORT_MIN)
    expect(first).toBeLessThanOrEqual(PREVIEW_RUNNER_PORT_MAX)
  })

  it("different projects spread over the range", () => {
    const span = PREVIEW_RUNNER_PORT_MAX - PREVIEW_RUNNER_PORT_MIN + 1
    const offsets = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => stablePortOffset(`project-${id}`, span)))
    expect(offsets.size).toBeGreaterThan(4)
  })

  it("moves on to the next free port when its own is busy or taken, then returns to its own", async () => {
    const own = (await allocatePort({ ...open, seed: "p" }))!
    expect(await allocatePort({ ...open, seed: "p", isFree: async (port) => port !== own })).toBe(own + 1 > PREVIEW_RUNNER_PORT_MAX ? PREVIEW_RUNNER_PORT_MIN : own + 1)
    expect(await allocatePort({ ...open, seed: "p", taken: new Set([own]) })).not.toBe(own)
    expect(await allocatePort({ ...open, seed: "p" })).toBe(own)
  })

  it("a recipe's own port still comes first, and without a seed the start is random", async () => {
    expect(await allocatePort({ ...open, seed: "p", preferred: 5350 })).toBe(5350)
    expect(await allocatePort({ ...open, random: () => 0 })).toBe(PREVIEW_RUNNER_PORT_MIN)
  })
})
