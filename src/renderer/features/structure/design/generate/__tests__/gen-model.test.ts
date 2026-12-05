import { describe, expect, it } from "vitest"
import { basedKey, basedOnOptions, defaultBasedOn, hasPending, parseBased, readPicks, type GenRunLike } from "../generate-model"

const run = (genId: string, createdAt: number, pickedBoardId: string | null = null): GenRunLike => ({ genId, brief: `brief ${genId}`, device: "m390", createdAt, state: "ready", count: 2, pickedBoardId })

describe("design generation model", () => {
  it("round-trips the sample key", () => {
    expect(parseBased(basedKey({ genId: "g1", index: 2 }))).toEqual({ genId: "g1", index: 2 })
    expect(parseBased("")).toBeNull()
    expect(parseBased("g1:9")).toBeNull()
    expect(basedKey(null)).toBe("")
  })
  it("builds the next screen on the newest pick, with the direction the owner chose", () => {
    const runs = [run("a", 1, "b1"), run("b", 3), run("c", 2, "b2")]
    expect(defaultBasedOn(runs, { c: 3 })).toEqual({ genId: "c", index: 3 })
    expect(defaultBasedOn(runs, {})).toEqual({ genId: "c", index: 0 })
    expect(defaultBasedOn([run("x", 1)], {})).toBeNull()
  })
  it("offers only runs that were picked from, newest first", () => {
    expect(basedOnOptions([run("a", 1, "b1"), run("b", 3), run("c", 2, "b2")], { c: 1 }).map((o) => o.value)).toEqual(["c:1", "a:0"])
  })
  it("reads stored picks defensively", () => {
    expect(readPicks('{"a":1,"b":7,"c":"x"}')).toEqual({ a: 1 })
    expect(readPicks("not json")).toEqual({})
    expect(readPicks(null)).toEqual({})
  })
  it("a run is busy while it or one of its directions is pending", () => {
    expect(hasPending("pending", [])).toBe(true)
    expect(hasPending("ready", [{ state: "ready" }, { state: "pending" }])).toBe(true)
    expect(hasPending("ready", [{ state: "ready" }, { state: "failed" }])).toBe(false)
  })
})
