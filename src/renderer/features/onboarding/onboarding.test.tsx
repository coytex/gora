import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../shared/i18n")
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const tr = createTranslator(catalogs)
  return { useT: () => (key: string, params?: Record<string, string | number>) => tr("en", key, params) }
})
vi.mock("../../components/ui/logo", () => ({ Logo: () => null }))
vi.mock("../../components/dialogs/settings-tabs/agents-server-runtime-tab", () => ({ AgentsServerRuntimeTab: () => <div>CONNECTION_FORM</div> }))
vi.mock("../../lib/trpc", () => ({ trpcClient: { runtimeTarget: { restart: { mutate: () => Promise.resolve() } } } }))

import { ServerStep, findServerInstaller } from "./server-step"
import { TourCoach, TourOffer } from "./tour"
import { createOnboardingController, type OnboardingApi } from "./onboarding-store"
import { decideOnboardingShell, wizardOwnsAiScreen } from "./onboarding-gate"
import { placeCoachCard } from "./tour-position"
import { defaultOnboardingState, restartedOnboardingState, type OnboardingPatch, type OnboardingState } from "../../../shared/onboarding"

const state = (patch: Partial<OnboardingState> = {}): OnboardingState => ({ ...defaultOnboardingState(), ...patch })

describe("wizard texts", () => {
  it("the Russian screen texts exist next to the English ones", async () => {
    const { catalogs } = await import("../../../shared/i18n/catalogs")
    const keys = (value: unknown, prefix = ""): string[] => Object.entries(value as Record<string, unknown>).flatMap(([key, v]) => typeof v === "object" && v && !("other" in v) ? keys(v, `${prefix}${key}.`) : [`${prefix}${key}`])
    expect(keys(catalogs.en.onboarding)).toEqual(keys(catalogs.ru.onboarding))
    expect(keys(catalogs.ru.onboarding).length).toBeGreaterThan(80)
    expect(keys(catalogs.en.serverInstaller)).toEqual(keys(catalogs.ru.serverInstaller))
  })

  it("the named step bar has the paths of the mockup: five steps to a server, three on this computer, three to join", async () => {
    const { PATH_STEPS, dotIndex, pathOfPlacement } = await import("./wizard-steps")
    expect(PATH_STEPS.main).toHaveLength(5)
    expect(PATH_STEPS.local).toHaveLength(3)
    expect(PATH_STEPS.join).toHaveLength(3)
    expect(pathOfPlacement("rent")).toBe("main")
    expect(pathOfPlacement("own")).toBe("main")
    expect(pathOfPlacement("local")).toBe("local")
    expect(pathOfPlacement("existing")).toBe("join")
    expect(pathOfPlacement(null)).toBe("main")
    expect(dotIndex("name", null, "local")).toEqual({ index: 0, total: 5, path: "main" })
    expect(dotIndex("where", "local", "local")).toEqual({ index: 1, total: 3, path: "local" })
    expect(dotIndex("check", "local", "local")).toEqual({ index: 2, total: 3, path: "local" })
    expect(dotIndex("server", "rent", "local")).toEqual({ index: 2, total: 5, path: "main" })
    expect(dotIndex("ai", "rent", "server")).toEqual({ index: 4, total: 5, path: "main" })
    expect(dotIndex("server", "existing", "local")).toEqual({ index: 1, total: 3, path: "join" })
    expect(dotIndex("ai", "existing", "server")).toEqual({ index: 2, total: 3, path: "join" })
  })
})

describe("server hand-off", () => {
  const noop = () => {}
  it("with no installer module the glob finds nothing and the step says so, with a way out", () => {
    expect(findServerInstaller({})).toBeNull()
    const html = renderToStaticMarkup(<ServerStep placement="rent" audience="solo" onInstalled={noop} onSwitchToLocal={noop} onUseExisting={noop} Installer={null} />)
    expect(html).toContain('data-server-installer="missing"')
    expect(html).toContain("Work on this computer")
    expect(html).toContain("Connect an existing server")
  })

  it("finds ServerInstaller in a module that has it and renders it with mode and audience", () => {
    const Fake = ({ mode, audience }: { mode: string; audience: string }) => <div>INSTALLER {mode} {audience}</div>
    expect(findServerInstaller({ a: {}, b: { ServerInstaller: Fake as never } })).toBe(Fake)
    const html = renderToStaticMarkup(<ServerStep placement="own" audience="team" onInstalled={noop} onSwitchToLocal={noop} onUseExisting={noop} Installer={Fake as never} />)
    expect(html).toContain("INSTALLER")
    expect(html).toContain("own")
    expect(html).toContain("team")
  })

  it("passes the callbacks under both names: the real installer takes onDone/onCancel, the contract onFinished/onBack", () => {
    let seen: Record<string, (...args: never[]) => void> = {}
    const Spy = (props: Record<string, never>) => { seen = props as never; return <div>SPY</div> }
    const calls: string[] = []
    const html = renderToStaticMarkup(<ServerStep placement="rent" audience="solo" onInstalled={(r) => calls.push(`installed ${r.connected} ${r.restartRequired}`)} onSwitchToLocal={() => calls.push("local")} onBack={() => calls.push("back")} onUseExisting={noop} Installer={Spy as never} />)
    // The wizard shell owns the window now: the installer is told it is embedded and gets no footer or header hooks of its own.
    expect((seen as unknown as { embedded: boolean }).embedded).toBe(true)
    seen.onCancel()
    seen.onBack()
    seen.onSwitchToLocal()
    seen.onDone()
    expect(calls).toEqual(["back", "back", "local", "installed true false"])
  })

  it("joining an existing Gora server first asks what the person has", () => {
    const html = renderToStaticMarkup(<ServerStep placement="existing" audience="solo" onInstalled={noop} onSwitchToLocal={noop} onUseExisting={noop} />)
    expect(html).toContain("How are you connecting?")
    expect(html).toContain("I have an invitation")
    expect(html).toContain("I have my own Gora server")
    expect(html).not.toContain("CONNECTION_FORM")
  })
})

describe("tour", () => {
  beforeEach(() => { vi.stubGlobal("window", { innerWidth: 1200, innerHeight: 800 }) })
  afterEach(() => vi.unstubAllGlobals())

  it("the offer has Show and Skip", () => {
    const html = renderToStaticMarkup(<TourOffer />)
    expect(html).toContain("Show how everything works?")
    expect(html).toContain("Six hints, under a minute.")
    expect(html).toContain(">Show me<")
    expect(html).toContain(">Skip<")
  })

  it("a coach mark shows the counter, text, and a Skip that is always there", () => {
    for (let index = 0; index < 6; index++) {
      const html = renderToStaticMarkup(<TourCoach state={state({ wizard: "done", step: "tour", tour: { status: "running", index } })} />)
      expect(html).toContain(`${index + 1} / 6`)
      expect(html).toContain(">Skip<")
      expect(html).toContain('aria-label="Skip the tour"')
      expect(html).toContain(index === 5 ? ">Done<" : ">Next<")
      expect(html.includes(">Back<")).toBe(index > 0)
    }
    expect(renderToStaticMarkup(<TourCoach state={state({ wizard: "done", tour: { status: "running", index: 2 } })} />)).toContain("Tasks")
  })

  it("places the card next to its element, and in the middle when there is none", () => {
    const view = { width: 1200, height: 800 }
    const card = { width: 300, height: 140 }
    expect(placeCoachCard({ left: 8, top: 100, width: 200, height: 30 }, view, card)).toEqual({ left: 220, top: 45, side: "right" })
    expect(placeCoachCard({ left: 900, top: 100, width: 290, height: 30 }, view, card).side).toBe("left")
    expect(placeCoachCard({ left: 100, top: 700, width: 1000, height: 40 }, view, card).side).toBe("above")
    expect(placeCoachCard(null, view, card)).toEqual({ left: 450, top: 330, side: "center" })
    expect(placeCoachCard({ left: 0, top: 0, width: 0, height: 0 }, view, card).side).toBe("center")
  })
})

describe("shell decision", () => {
  it("loading, wizard, app", () => {
    expect(decideOnboardingShell({ ready: false, state: null }, "local")).toBe("loading")
    expect(decideOnboardingShell({ ready: true, state: null }, "local")).toBe("app")
    expect(decideOnboardingShell({ ready: true, state: state() }, "local")).toBe("wizard")
    expect(decideOnboardingShell({ ready: true, state: state({ step: "ai" }) }, "local")).toBe("app")
    expect(decideOnboardingShell({ ready: true, state: state({ step: "tour" }) }, "local")).toBe("app")
    expect(decideOnboardingShell({ ready: true, state: state({ wizard: "done" }) }, "local")).toBe("app")
    expect(decideOnboardingShell({ ready: true, state: state({ step: "server", placement: "own" }) }, "server")).toBe("app")
  })
  it("the app draws screen 5 only while the wizard is on it", () => {
    expect(wizardOwnsAiScreen({ ready: true, state: state({ step: "ai" }) }, "local")).toBe(true)
    expect(wizardOwnsAiScreen({ ready: true, state: state({ step: "ai", wizard: "done" }) }, "local")).toBe(false)
    expect(wizardOwnsAiScreen({ ready: true, state: state({ step: "check" }) }, "server")).toBe(true)
    expect(wizardOwnsAiScreen({ ready: false, state: null }, "local")).toBe(false)
  })
})

describe("onboarding store", () => {
  function fakeApi(initial: OnboardingState | null) {
    let current = initial
    const calls: OnboardingPatch[] = []
    const api: OnboardingApi = {
      getOnboarding: async () => current,
      updateOnboarding: async (patch) => { calls.push(patch); return current ? { ...current, ...patch, tour: { ...current.tour, ...patch.tour } } as OnboardingState : null },
      restartOnboardingWizard: async () => (current = current ? restartedOnboardingState(current) : null),
      restartOnboardingTour: async () => current,
      onboardingLocalCheck: async () => ({ items: [], status: "ok" }),
    }
    return { api, calls }
  }

  it("without the desktop API it is ready at once with no state, so nothing is ever shown", async () => {
    const controller = createOnboardingController(() => undefined)
    expect(controller.getSnapshot()).toEqual({ ready: true, state: null })
    await controller.update({ step: "mode" })
    expect(controller.getSnapshot().state).toBeNull()
    expect(await controller.localCheck()).toBeNull()
  })

  it("loads, then applies a change before the disk answers, and keeps the saved answer", async () => {
    const { api, calls } = fakeApi(state())
    const controller = createOnboardingController(() => api)
    expect(controller.getSnapshot().ready).toBe(false)
    const seen: Array<string | undefined> = []
    controller.subscribe(() => seen.push(controller.getSnapshot().state?.step))
    await controller.load()
    expect(controller.getSnapshot()).toMatchObject({ ready: true, state: { step: "name" } })
    const pending = controller.update({ step: "mode", audience: "team" })
    expect(controller.getSnapshot().state).toMatchObject({ step: "mode", audience: "team" })
    await pending
    expect(calls).toEqual([{ step: "mode", audience: "team" }])
    expect(seen).toContain("mode")
  })

  it("a failing main process leaves the app usable (ready, no state)", async () => {
    const controller = createOnboardingController(() => ({ getOnboarding: async () => { throw new Error("ipc") } }))
    await controller.load()
    expect(controller.getSnapshot()).toEqual({ ready: true, state: null })
  })

  it("restart wizard puts the wizard back at the first screen", async () => {
    const { api } = fakeApi(state({ wizard: "done", step: "tour", audience: "team" }))
    const controller = createOnboardingController(() => api)
    await controller.load()
    await controller.restartWizard()
    expect(controller.getSnapshot().state).toMatchObject({ wizard: "pending", step: "name", audience: "team", reason: "rerun" })
  })
})
