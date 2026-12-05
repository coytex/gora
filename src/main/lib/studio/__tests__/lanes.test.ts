import { describe, expect, it } from "vitest"
import { createStudioLanes, DEFAULT_LANE_LIMITS, laneFor, laneNeedsModel } from "../lanes"

describe("studio lanes", () => {
  it("has the plan's limits: 4 cloud, and one each of heavy, light, attach and mac", () => {
    expect(DEFAULT_LANE_LIMITS).toEqual({ cloud: 4, heavy: 1, light: 1, attach: 1, mac: 1 })
  })

  it("lets a lane fill up, refuses past its limit and frees a place when it is given back", () => {
    const lanes = createStudioLanes()
    const places = [1, 2, 3, 4].map(() => lanes.tryEnter("cloud"))
    expect(places.every((release) => release !== null)).toBe(true)
    expect(lanes.tryEnter("cloud")).toBeNull()
    expect(lanes.busy("cloud")).toBe(4)
    places[0]!()
    expect(lanes.busy("cloud")).toBe(3)
    expect(lanes.tryEnter("cloud")).not.toBeNull()
  })

  it("keeps lanes independent: a full heavy lane does not hold up the others", () => {
    const lanes = createStudioLanes()
    expect(lanes.tryEnter("heavy")).not.toBeNull()
    expect(lanes.tryEnter("heavy")).toBeNull()
    for (const lane of ["light", "attach", "mac", "cloud"] as const) expect(lanes.tryEnter(lane)).not.toBeNull()
  })

  it("gives a place back only once, however often the release is called", () => {
    const lanes = createStudioLanes()
    const release = lanes.tryEnter("heavy")!
    release()
    release()
    expect(lanes.busy("heavy")).toBe(0)
    expect(lanes.tryEnter("heavy")).not.toBeNull()
    expect(lanes.tryEnter("heavy")).toBeNull()
  })

  it("picks the lane from the provider, and for the local server from the model", () => {
    expect(laneFor("openrouter", null)).toBe("cloud")
    expect(laneFor("fal", null)).toBe("cloud")
    expect(laneFor("local-mac", null)).toBe("mac")
    const local = (lane: "heavy" | "light" | "attach") => ({ local: { engine: "e", target: "server" as const, lane, expectedSeconds: null, realTimeFactor: null, license: null, commercialOk: null, measured: false } })
    expect(laneFor("local-server", local("light"))).toBe("light")
    expect(laneFor("local-server", local("attach"))).toBe("attach")
    // Unknown: the safe side.
    expect(laneFor("local-server", null)).toBe("heavy")
    expect(laneNeedsModel("local-server")).toBe(true)
    expect(laneNeedsModel("openai")).toBe(false)
  })

  it("accepts other limits", () => {
    const lanes = createStudioLanes({ heavy: 2 })
    expect(lanes.tryEnter("heavy")).not.toBeNull()
    expect(lanes.tryEnter("heavy")).not.toBeNull()
    expect(lanes.tryEnter("heavy")).toBeNull()
  })
})
