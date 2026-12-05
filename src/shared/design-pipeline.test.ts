import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  acceptanceSchema, acceptanceState, addNote, addShot, PIPELINE_LIMITS, pipelineContextLine, pipelineCounts, screenBuildStatus, screenFileHash,
  screenNoteSchema, shotRefSchema, shotsOfScreen, thumbnailMap, thumbnailShot,
  type ScreenAcceptance, type ScreenBuildFacts, type ScreenNote, type ShotRef,
} from "./design-pipeline"

const SCREEN = "screen:web/orders.list"
const OTHER = "screen:web/orders.detail"
const HASH = "a".repeat(64)
const HASH2 = "b".repeat(64)

let n = 0
const shot = (o: Partial<ShotRef> = {}): ShotRef => {
  n++
  const id = o.id ?? `shot-abc${String(n).padStart(6, "0")}`
  return {
    id, screen: SCREEN, state: "ready", viewport: "desktop", theme: "light", assetId: `asset${String(n).padStart(7, "0")}`.slice(0, 12),
    sha256: "c".repeat(64), bytes: 100, mime: "image/png", at: n, by: "chat-1", ...o,
  }
}
const acc = (o: Partial<ScreenAcceptance> = {}): ScreenAcceptance => ({ screen: SCREEN, hash: HASH, shotIds: ["shot-a", "shot-b"], at: 10, ...o })
const facts = (o: Partial<ScreenBuildFacts> = {}): ScreenBuildFacts => ({
  sourceFound: true, claimed: false, taskRunning: false, blocking: 0, drift: 0, acceptance: null, screenHash: HASH, shotIds: ["shot-a", "shot-b"], ...o,
})

describe("fixtures", () => {
  it("shot fixtures pass shotRefSchema", () => {
    expect(shotRefSchema.safeParse(shot()).success).toBe(true)
    expect(shotRefSchema.safeParse(shot({ viewport: "phone", theme: "dark", mime: "image/webp" })).success).toBe(true)
  })
})

describe("screenBuildStatus", () => {
  it("planned when no source is found", () => {
    expect(screenBuildStatus(facts({ sourceFound: false })).status).toBe("planned")
  })
  it("in_progress when claimed or a task runs", () => {
    expect(screenBuildStatus(facts({ claimed: true })).status).toBe("in_progress")
    expect(screenBuildStatus(facts({ taskRunning: true })).status).toBe("in_progress")
    expect(screenBuildStatus(facts({ sourceFound: false, claimed: true })).status).toBe("in_progress")
  })
  it("in_progress wins over a valid acceptance and over drift", () => {
    expect(screenBuildStatus(facts({ claimed: true, acceptance: acc() })).status).toBe("in_progress")
    expect(screenBuildStatus(facts({ taskRunning: true, drift: 2, acceptance: acc() })).status).toBe("in_progress")
  })
  it("built when found and clean", () => {
    expect(screenBuildStatus(facts())).toEqual({ status: "built", acceptance: "none" })
  })
  it("drifted on blocking findings or on drift facts", () => {
    expect(screenBuildStatus(facts({ blocking: 1 })).status).toBe("drifted")
    expect(screenBuildStatus(facts({ drift: 1 })).status).toBe("drifted")
  })
  it("accepted when the acceptance is valid on a built screen", () => {
    expect(screenBuildStatus(facts({ acceptance: acc() }))).toEqual({ status: "accepted", acceptance: "valid" })
  })
  it("an edited screen reads built again (design-changed)", () => {
    expect(screenBuildStatus(facts({ acceptance: acc(), screenHash: HASH2 }))).toEqual({ status: "built", acceptance: "design-changed" })
  })
  it("a newer shot makes it built again (shots-changed)", () => {
    expect(screenBuildStatus(facts({ acceptance: acc(), shotIds: ["shot-a", "shot-b", "shot-c"] }))).toEqual({ status: "built", acceptance: "shots-changed" })
  })
  it("drifted wins over accepted", () => {
    expect(screenBuildStatus(facts({ acceptance: acc(), drift: 1 })).status).toBe("drifted")
    expect(screenBuildStatus(facts({ acceptance: acc(), blocking: 2 })).status).toBe("drifted")
  })
  it("sourceFound=false wins over a valid acceptance", () => {
    expect(screenBuildStatus(facts({ sourceFound: false, acceptance: acc() })).status).toBe("planned")
  })
})

describe("acceptanceState", () => {
  it("none without an acceptance", () => {
    expect(acceptanceState(null, HASH, [])).toBe("none")
    expect(acceptanceState(undefined, HASH, [])).toBe("none")
  })
  it("valid when hash and shots are the same", () => {
    expect(acceptanceState(acc(), HASH, ["shot-a", "shot-b"])).toBe("valid")
  })
  it("shot id order does not matter", () => {
    expect(acceptanceState(acc(), HASH, ["shot-b", "shot-a"])).toBe("valid")
    expect(acceptanceState(acc({ shotIds: ["shot-b", "shot-a"] }), HASH, ["shot-a", "shot-b"])).toBe("valid")
  })
  it("design-changed on another hash", () => {
    expect(acceptanceState(acc(), HASH2, ["shot-a", "shot-b"])).toBe("design-changed")
  })
  it("a vanished shot breaks it", () => {
    expect(acceptanceState(acc(), HASH, ["shot-a"])).toBe("shots-changed")
  })
  it("an extra shot breaks it", () => {
    expect(acceptanceState(acc(), HASH, ["shot-a", "shot-b", "shot-c"])).toBe("shots-changed")
  })
  it("a replaced shot breaks it", () => {
    expect(acceptanceState(acc(), HASH, ["shot-a", "shot-x"])).toBe("shots-changed")
  })
  it("accepted without shots stays valid with none", () => {
    expect(acceptanceState(acc({ shotIds: [], withoutShots: true }), HASH, [])).toBe("valid")
  })
})

describe("pipelineCounts", () => {
  it("counts per status, unbuilt, awaiting and total", () => {
    const c = pipelineCounts(["planned", "planned", "in_progress", "built", "built", "built", "drifted", "accepted"])
    expect(c).toEqual({ planned: 2, in_progress: 1, built: 3, drifted: 1, accepted: 1, total: 8, unbuilt: 3, awaiting: 3 })
  })
  it("empty input is all zeros", () => {
    expect(pipelineCounts([])).toEqual({ planned: 0, in_progress: 0, built: 0, drifted: 0, accepted: 0, total: 0, unbuilt: 0, awaiting: 0 })
  })
})

describe("addShot", () => {
  it("adds to an empty list", () => {
    const s = shot()
    const r = addShot([], s)
    expect(r.shots).toEqual([s])
    expect(r.replaced).toBeNull()
    expect(r.evicted).toEqual([])
  })
  it("the same slot is replaced and returned as replaced", () => {
    const old = shot()
    const other = shot({ viewport: "phone" })
    const fresh = shot()
    const r = addShot([old, other], fresh)
    expect(r.replaced).toBe(old)
    expect(r.shots).toHaveLength(2)
    expect(r.shots).toContain(fresh)
    expect(r.shots).toContain(other)
    expect(r.shots).not.toContain(old)
    expect(r.evicted).toEqual([])
  })
  it("a different state, window or theme is another slot", () => {
    const base = shot()
    for (const o of [{ state: "empty" }, { viewport: "tablet" as const }, { theme: "dark" as const }]) {
      const r = addShot([base], shot(o))
      expect(r.replaced).toBeNull()
      expect(r.shots).toHaveLength(2)
    }
  })
  it("the per-screen cap evicts the oldest of that screen only", () => {
    const limits = { perScreen: 3, total: 100 }
    const foreign = shot({ screen: OTHER, at: 1 })
    const a = shot({ state: "loading", at: 2 })
    const b = shot({ state: "empty", at: 3 })
    const c = shot({ state: "error", at: 4 })
    const fresh = shot({ state: "edge", at: 5 })
    const r = addShot([foreign, a, b, c], fresh, limits)
    expect(r.evicted).toEqual([a])
    expect(r.shots).toContain(foreign)
    expect(r.shots).toContain(fresh)
    expect(r.shots.filter((s) => s.screen === SCREEN)).toHaveLength(3)
  })
  it("the project cap evicts the oldest of all", () => {
    const limits = { perScreen: 100, total: 5 }
    const list = [
      shot({ screen: OTHER, at: 1 }),
      shot({ state: "loading", at: 2 }),
      shot({ screen: OTHER, state: "empty", at: 3 }),
      shot({ state: "empty", at: 4 }),
      shot({ state: "error", at: 5 }),
    ]
    const fresh = shot({ state: "edge", at: 6 })
    const r = addShot(list, fresh, limits)
    expect(r.evicted).toEqual([list[0]])
    expect(r.shots).toHaveLength(5)
    expect(r.shots).toContain(fresh)
  })
  it("the new shot is never evicted even when it is the oldest", () => {
    const limits = { perScreen: 2, total: 100 }
    const a = shot({ state: "loading", at: 50 })
    const b = shot({ state: "empty", at: 60 })
    const fresh = shot({ state: "error", at: 1 })
    const r = addShot([a, b], fresh, limits)
    expect(r.shots).toContain(fresh)
    expect(r.evicted).toEqual([a])
    const r2 = addShot([shot({ screen: OTHER, at: 9 }), shot({ screen: OTHER, state: "empty", at: 9 })], shot({ at: 1 }), { perScreen: 100, total: 2 })
    expect(r2.shots.some((s) => s.screen === SCREEN)).toBe(true)
    expect(r2.shots).toHaveLength(2)
  })
  it("does not mutate the input array", () => {
    const list = [shot(), shot({ viewport: "phone" })]
    const copy = [...list]
    addShot(list, shot(), { perScreen: 1, total: 1 })
    expect(list).toEqual(copy)
    expect(list).toHaveLength(2)
  })
})

describe("thumbnails", () => {
  it("null with no shots", () => {
    expect(thumbnailShot([], SCREEN)).toBeNull()
    expect(thumbnailShot([shot({ screen: OTHER })], SCREEN)).toBeNull()
  })
  it("prefers the ready state", () => {
    const ready = shot({ state: "ready", viewport: "phone", theme: "dark", at: 1 })
    const empty = shot({ state: "empty", viewport: "desktop", theme: "light", at: 9 })
    expect(thumbnailShot([empty, ready], SCREEN)).toBe(ready)
  })
  it("then the widest window", () => {
    const phone = shot({ viewport: "phone", at: 9 })
    const tablet = shot({ viewport: "tablet", at: 5 })
    const desktop = shot({ viewport: "desktop", at: 1 })
    expect(thumbnailShot([phone, tablet, desktop], SCREEN)).toBe(desktop)
    expect(thumbnailShot([phone, tablet], SCREEN)).toBe(tablet)
  })
  it("then the light theme", () => {
    const dark = shot({ theme: "dark", at: 9 })
    const light = shot({ theme: "light", at: 1 })
    expect(thumbnailShot([dark, light], SCREEN)).toBe(light)
  })
  it("then the newest", () => {
    const o = shot({ state: "ready", at: 1 })
    const nw = shot({ state: "ready", viewport: "desktop", theme: "light", at: 7, id: "shot-zzzzzz1" })
    expect(thumbnailShot([o, nw], SCREEN)).toBe(nw)
  })
  it("a known non-ready state beats a custom state", () => {
    const custom = shot({ state: "hover-open", at: 9 })
    const empty = shot({ state: "empty", viewport: "phone", at: 1 })
    expect(thumbnailShot([custom, empty], SCREEN)).toBe(empty)
  })
  it("thumbnailMap gives gora-asset urls per screen", () => {
    const a = shot()
    const b = shot({ screen: OTHER })
    const m = thumbnailMap([a, b])
    expect(m.size).toBe(2)
    expect(m.get(SCREEN)).toBe(`gora-asset://${a.assetId}`)
    expect(m.get(OTHER)).toBe(`gora-asset://${b.assetId}`)
    expect(thumbnailMap([]).size).toBe(0)
  })
  it("shotsOfScreen is newest first and only that screen", () => {
    const a = shot({ at: 1 })
    const b = shot({ state: "empty", at: 3 })
    const c = shot({ state: "error", at: 2 })
    const x = shot({ screen: OTHER, at: 9 })
    expect(shotsOfScreen([a, x, b, c], SCREEN)).toEqual([b, c, a])
  })
})

describe("addNote", () => {
  let k = 0
  const note = (o: Partial<ScreenNote> = {}): ScreenNote => {
    k++
    return { id: `note-${String(k).padStart(6, "0")}`, screen: SCREEN, text: `t${k}`, kind: "comment", at: k, ...o }
  }
  it("appends under the caps", () => {
    const a = note()
    const b = note()
    expect(addNote([a], b)).toEqual([a, b])
  })
  it("per-screen cap drops the oldest of that screen", () => {
    const foreign = note({ screen: OTHER, at: 0 })
    const own = Array.from({ length: PIPELINE_LIMITS.notesPerScreen }, (_, i) => note({ at: 100 + i }))
    const fresh = note({ at: 500 })
    const r = addNote([foreign, ...own], fresh)
    expect(r).toHaveLength(PIPELINE_LIMITS.notesPerScreen + 1)
    expect(r).not.toContain(own[0])
    expect(r).toContain(own[1])
    expect(r).toContain(foreign)
    expect(r).toContain(fresh)
  })
  it("project cap drops the oldest overall", () => {
    const list = Array.from({ length: PIPELINE_LIMITS.notes }, (_, i) => note({ screen: `screen:web/s${i}`, at: 10 + i }))
    const fresh = note({ screen: "screen:web/fresh", at: 99999 })
    const r = addNote(list, fresh)
    expect(r).toHaveLength(PIPELINE_LIMITS.notes)
    expect(r).not.toContain(list[0])
    expect(r).toContain(list[1])
    expect(r).toContain(fresh)
  })
  it("does not mutate the input", () => {
    const list = [note()]
    addNote(list, note())
    expect(list).toHaveLength(1)
  })
})

describe("pipelineContextLine", () => {
  const base = { brand: "approved", ux: "approved", screens: 14, unbuilt: 3, awaiting: 2, violations: 5 } as const
  it("the full line", () => {
    expect(pipelineContextLine(base)).toBe("дизайн: бренд утверждён, UX-схема утверждена, 14 экранов, 3 не построены, 2 ждут приёмки, 5 нарушений")
  })
  it("singular forms", () => {
    const line = pipelineContextLine({ ...base, screens: 1, unbuilt: 1, awaiting: 1, violations: 1 })
    expect(line).toBe("дизайн: бренд утверждён, UX-схема утверждена, 1 экран, 1 не построен, 1 ждёт приёмки, 1 нарушение")
  })
  it("plural forms of screens", () => {
    const screens = (s: number) => pipelineContextLine({ ...base, screens: s })
    expect(screens(21)).toContain(", 21 экран,")
    expect(screens(22)).toContain(", 22 экрана,")
    expect(screens(11)).toContain(", 11 экранов,")
    expect(screens(12)).toContain(", 12 экранов,")
    expect(screens(0)).toContain(", 0 экранов,")
    expect(screens(104)).toContain(", 104 экрана,")
  })
  it("violations plural", () => {
    expect(pipelineContextLine({ ...base, violations: 2 })).toMatch(/, 2 нарушения$/)
    expect(pipelineContextLine({ ...base, violations: 0 })).toMatch(/, 0 нарушений$/)
  })
  it("zero unbuilt and awaiting use the plural wording", () => {
    const line = pipelineContextLine({ ...base, unbuilt: 0, awaiting: 0 })
    expect(line).toContain(", 0 не построены, 0 ждут приёмки,")
  })
  it("brand and ux wording", () => {
    expect(pipelineContextLine({ ...base, brand: "none", ux: "none" })).toMatch(/^дизайн: бренда нет, UX-схемы нет, /)
    expect(pipelineContextLine({ ...base, brand: "proposed", ux: "proposed" })).toMatch(/^дизайн: бренд на утверждении, UX-схема на утверждении, /)
  })
})

describe("screenFileHash", () => {
  it("is sha256 hex of the text", () => {
    const text = "{\n  \"key\": \"screen:web/x\"\n}\n"
    const h = screenFileHash(text)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(h).toBe(createHash("sha256").update(text).digest("hex"))
    expect(screenFileHash(text)).toBe(h)
  })
  it("differs for a one-space edit", () => {
    expect(screenFileHash("a b")).not.toBe(screenFileHash("a  b"))
    expect(screenFileHash("x")).not.toBe(screenFileHash("x "))
  })
})

describe("schemas", () => {
  const goodAcc = { screen: SCREEN, hash: HASH, shotIds: ["shot-abc123"], at: 5 }
  const goodNote = { id: "note-abc123", screen: SCREEN, text: "hi", kind: "comment", at: 0 }

  it("acceptanceSchema accepts a valid value", () => {
    expect(acceptanceSchema.safeParse(goodAcc).success).toBe(true)
  })
  it("acceptanceSchema rejects unknown keys and bad fields", () => {
    expect(acceptanceSchema.safeParse({ ...goodAcc, extra: 1 }).success).toBe(false)
    expect(acceptanceSchema.safeParse({ ...goodAcc, screen: "web/orders" }).success).toBe(false)
    expect(acceptanceSchema.safeParse({ ...goodAcc, hash: "xyz" }).success).toBe(false)
    expect(acceptanceSchema.safeParse({ ...goodAcc, hash: "A".repeat(64) }).success).toBe(false)
    expect(acceptanceSchema.safeParse({ ...goodAcc, at: 0 }).success).toBe(false)
  })
  it("screenNoteSchema accepts a valid value and trims text", () => {
    const r = screenNoteSchema.safeParse({ ...goodNote, text: "  hi  " })
    expect(r.success).toBe(true)
    expect(r.success && r.data.text).toBe("hi")
  })
  it("screenNoteSchema rejects unknown keys, bad ids, blank text and bad kinds", () => {
    expect(screenNoteSchema.safeParse({ ...goodNote, extra: true }).success).toBe(false)
    expect(screenNoteSchema.safeParse({ ...goodNote, id: "n-1" }).success).toBe(false)
    expect(screenNoteSchema.safeParse({ ...goodNote, id: "note-ABCDEF" }).success).toBe(false)
    expect(screenNoteSchema.safeParse({ ...goodNote, screen: "nope" }).success).toBe(false)
    expect(screenNoteSchema.safeParse({ ...goodNote, text: "   " }).success).toBe(false)
    expect(screenNoteSchema.safeParse({ ...goodNote, kind: "other" }).success).toBe(false)
  })
  it("shotRefSchema rejects too many bytes and a non-image mime", () => {
    expect(shotRefSchema.safeParse(shot({ bytes: PIPELINE_LIMITS.shotBytes })).success).toBe(true)
    expect(shotRefSchema.safeParse(shot({ bytes: PIPELINE_LIMITS.shotBytes + 1 })).success).toBe(false)
    expect(shotRefSchema.safeParse(shot({ bytes: 0 })).success).toBe(false)
    expect(shotRefSchema.safeParse({ ...shot(), mime: "text/html" }).success).toBe(false)
    expect(shotRefSchema.safeParse({ ...shot(), mime: "image/svg+xml" }).success).toBe(false)
  })
  it("shotRefSchema rejects unknown keys and a bad id", () => {
    expect(shotRefSchema.safeParse({ ...shot(), extra: 1 }).success).toBe(false)
    expect(shotRefSchema.safeParse(shot({ id: "shot-ab" })).success).toBe(false)
  })
})
