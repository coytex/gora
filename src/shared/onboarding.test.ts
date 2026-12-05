import { describe, expect, it } from "vitest"
import {
  TOUR_STEPS,
  applyOnboardingPatch,
  checkName,
  decideInitialOnboarding,
  defaultOnboardingState,
  diskStatus,
  doneOnboardingState,
  effectiveStep,
  isEarlyStep,
  parseOnboardingState,
  restartedOnboardingState,
  restartedTour,
  shouldShowTour,
  shouldShowTourOffer,
  shouldShowWizard,
  stepAfter,
  stepBefore,
  tourReduce,
  visibleSteps,
  worstStatus,
} from "./onboarding"

const NOW = 1_700_000_000_000
const base = { stored: null, profileExisted: false, serverConfigured: false, demo: false, now: NOW }

describe("who sees the wizard", () => {
  it("a brand-new installation is fresh and pending", () => {
    const state = decideInitialOnboarding(base)
    expect(state.wizard).toBe("pending")
    expect(state.step).toBe("name")
    expect(state.reason).toBe("fresh")
    expect(shouldShowWizard(state)).toBe(true)
  })

  it("an update of an installation whose profile already existed never shows it", () => {
    const state = decideInitialOnboarding({ ...base, profileExisted: true })
    expect(state.wizard).toBe("done")
    expect(state.reason).toBe("existing-install")
    expect(state.tour.status).toBe("skipped")
    expect(shouldShowWizard(state)).toBe(false)
    expect(shouldShowTour(state)).toBe(false)
  })

  it("a configured server means set up, even without a profile file", () => {
    expect(shouldShowWizard(decideInitialOnboarding({ ...base, serverConfigured: true }))).toBe(false)
  })

  it("demo mode never shows it", () => {
    expect(shouldShowWizard(decideInitialOnboarding({ ...base, demo: true }))).toBe(false)
  })

  it("a stored state wins over the installation, so a fresh install that quit midway resumes", () => {
    const stored = { ...defaultOnboardingState("fresh"), step: "where" as const, audience: "team" as const }
    const state = decideInitialOnboarding({ ...base, profileExisted: true, stored })
    expect(state).toBe(stored)
    expect(shouldShowWizard(state)).toBe(true)
  })

  it("no state (no desktop API) shows nothing", () => {
    expect(shouldShowWizard(null)).toBe(false)
    expect(shouldShowTour(null)).toBe(false)
    expect(shouldShowTourOffer(null)).toBe(false)
  })
})

describe("stored state", () => {
  it("round-trips and repairs unknown fields", () => {
    const state = { ...defaultOnboardingState(), audience: "team" as const, placement: "own" as const, stats: true, step: "server" as const }
    expect(parseOnboardingState(JSON.parse(JSON.stringify(state)))).toEqual(state)
    const odd = parseOnboardingState({ version: 1, wizard: "pending", step: "name", audience: "boss", placement: 5, stats: "yes", tour: { status: "weird", index: -4 }, reason: "x" })
    expect(odd).toMatchObject({ audience: null, placement: null, stats: false, tour: { status: "pending", index: 0 }, reason: "fresh" })
  })

  it("rejects garbage", () => {
    for (const bad of [null, 5, "x", {}, { version: 2, wizard: "pending", step: "name" }, { version: 1, wizard: "maybe", step: "name" }, { version: 1, wizard: "done", step: "nowhere" }]) {
      expect(parseOnboardingState(bad)).toBeNull()
    }
  })

  it("finishing stamps the time once; invalid patch fields are ignored", () => {
    const start = defaultOnboardingState()
    const done = applyOnboardingPatch(start, { wizard: "done", audience: "boss" as never, step: "nope" as never, tour: { index: -1, status: "running" } }, NOW)
    expect(done).toMatchObject({ wizard: "done", completedAt: NOW, reason: "completed", step: "name", audience: null, tour: { status: "running", index: 0 } })
    expect(applyOnboardingPatch(done, { wizard: "done" }, NOW + 5).completedAt).toBe(NOW)
  })

  it("running it again keeps the answers and starts over", () => {
    const finished = applyOnboardingPatch({ ...defaultOnboardingState(), audience: "team", placement: "rent" }, { wizard: "done", tour: { status: "done", index: 5 } }, NOW)
    const again = restartedOnboardingState(finished)
    expect(again).toMatchObject({ wizard: "pending", step: "name", audience: "team", placement: "rent", reason: "rerun", completedAt: null, tour: { status: "pending", index: 0 } })
    const tour = restartedTour(doneOnboardingState("existing-install", NOW))
    expect(tour.wizard).toBe("done")
    expect(shouldShowTour(tour)).toBe(true)
  })
})

describe("paths and steps", () => {
  it("local: name, mode, where, check, ai, tour", () => {
    expect(visibleSteps("local")).toEqual(["name", "mode", "where", "check", "ai", "tour"])
  })
  it.each(["rent", "own", "existing"] as const)("%s goes through the server hand-off", (placement) => {
    expect(visibleSteps(placement)).toEqual(["name", "mode", "where", "server", "ai", "tour"])
    expect(stepAfter("where", { placement })).toBe("server")
    expect(stepAfter("server", { placement })).toBe("ai")
    expect(stepBefore("ai", { placement })).toBe("server")
  })
  it("on a server target the where, server and check screens are gone", () => {
    expect(visibleSteps("rent", "server")).toEqual(["name", "mode", "ai", "tour"])
    expect(stepAfter("mode", { placement: null }, "server")).toBe("ai")
  })
  it("after the app restarted into the server the wizard resumes at the AI screen", () => {
    for (const step of ["where", "server", "check"] as const) {
      expect(effectiveStep({ ...defaultOnboardingState(), step, placement: "existing" }, "server")).toBe("ai")
      expect(effectiveStep({ ...defaultOnboardingState(), step, placement: "existing" }, "local")).toBe(step)
    }
    expect(effectiveStep({ ...defaultOnboardingState(), step: "mode" }, "server")).toBe("mode")
  })
  it("the first screen has no back", () => {
    expect(stepBefore("name", { placement: null })).toBeNull()
    expect(isEarlyStep("ai")).toBe(false)
    expect(isEarlyStep("check")).toBe(true)
  })
})

describe("name", () => {
  it("trims, collapses spaces, and checks the length", () => {
    expect(checkName("  Анна   Петрова ")).toEqual({ ok: true, name: "Анна Петрова" })
    expect(checkName("   ")).toEqual({ ok: false, reason: "empty" })
    expect(checkName("я".repeat(60)).ok).toBe(true)
    expect(checkName("я".repeat(61))).toEqual({ ok: false, reason: "too-long" })
  })
})

describe("tour", () => {
  const running = (index: number) => ({ status: "running" as const, index })
  it("has the six steps of the design", () => {
    expect(TOUR_STEPS.map((step) => step.id)).toEqual(["hub", "projects", "tasks", "input", "files", "settings"])
  })
  it("steps forward and back inside the bounds and finishes at the end", () => {
    expect(tourReduce(running(0), "next")).toEqual(running(1))
    expect(tourReduce(running(0), "back")).toEqual(running(0))
    expect(tourReduce(running(5), "next")).toEqual({ status: "done", index: 5 })
    expect(tourReduce(running(3), "finish")).toEqual({ status: "done", index: 5 })
  })
  it("skip keeps the place and ends it", () => {
    expect(tourReduce(running(2), "skip")).toEqual({ status: "skipped", index: 2 })
  })
  it("a tour that is not running ignores actions (progress cannot be revived by a stray click)", () => {
    const skipped = { status: "skipped" as const, index: 2 }
    expect(tourReduce(skipped, "next")).toBe(skipped)
  })
  it("is offered after the wizard asks, shown only once the wizard is done", () => {
    const offer = { ...defaultOnboardingState(), step: "tour" as const }
    expect(shouldShowTourOffer(offer)).toBe(true)
    expect(shouldShowTour(offer)).toBe(false)
    const started = applyOnboardingPatch(offer, { wizard: "done", tour: { status: "running", index: 0 } }, NOW)
    expect(shouldShowTourOffer(started)).toBe(false)
    expect(shouldShowTour(started)).toBe(true)
    // progress survives a restart: the stored index is what resumes
    expect(parseOnboardingState(JSON.parse(JSON.stringify(applyOnboardingPatch(started, { tour: { index: 3 } }, NOW))))?.tour).toEqual({ status: "running", index: 3 })
  })
})

describe("local check rules", () => {
  const gb = (n: number) => n * 1024 ** 3
  it("grades the free disk", () => {
    expect(diskStatus(gb(50))).toEqual({ id: "disk", status: "ok", detail: "50" })
    expect(diskStatus(gb(3))).toMatchObject({ status: "warn", detail: "3.0" })
    expect(diskStatus(gb(0.4))).toMatchObject({ status: "fail" })
    expect(diskStatus(null)).toEqual({ id: "disk", status: "warn", detail: null })
  })
  it("the worst item wins", () => {
    expect(worstStatus([{ id: "disk", status: "ok", detail: null }, { id: "git", status: "warn", detail: null }])).toBe("warn")
    expect(worstStatus([{ id: "disk", status: "warn", detail: null }, { id: "tools", status: "fail", detail: null }])).toBe("fail")
    expect(worstStatus([])).toBe("ok")
  })
})
