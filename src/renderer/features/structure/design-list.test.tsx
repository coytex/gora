// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DesignOverview } from "../../../shared/design-findings"
import { DesignList } from "./design-list"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  data: undefined as unknown,
  approve: vi.fn(async (_input: unknown) => ({})),
  unapprove: vi.fn(async (_input: unknown) => ({})),
  invalidate: vi.fn(),
}))

vi.mock("../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ design: { get: { invalidate: h.invalidate } } }),
    design: {
      get: { useQuery: () => ({ data: h.data, isError: false }) },
      approve: { useMutation: () => ({ mutateAsync: h.approve, isPending: false }) },
      unapprove: { useMutation: () => ({ mutateAsync: h.unapprove, isPending: false }) },
    },
  },
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))

const overview: DesignOverview = {
  brand: { present: true, summary: "Calm and exact", mood: "quiet", tokens: 12, typeSteps: 5, rules: 3, prohibitions: 2, blocking: 0 },
  components: [
    { key: "button", name: "Button", states: 4, missing: [] },
    { key: "card", name: "Card", states: 1, missing: ["hover", "focus"] },
  ],
  screens: [
    {
      key: "home", name: "Home", route: "/", app: "web", built: false, claimedBy: "agent-1", blocking: 1, warnings: 0, actions: { total: 3, bound: 2 },
      states: [
        { id: "ready", status: "described" }, { id: "loading", status: "missing" }, { id: "empty", status: "notNeeded" },
        { id: "error", status: "described" }, { id: "edge", status: "missing" },
      ],
    },
  ],
  journeys: [{ key: "signup", name: "Sign up", steps: 4, successEnd: "home", ok: true }],
  findings: [
    { rule: "states.missing", severity: "block", where: "screen:home", message: "No loading state", fix: "Describe the loading state" },
    { rule: "tokens.unused", severity: "hint", where: "token:x", message: "Unused", fix: "Remove it" },
  ] as unknown as DesignOverview["findings"],
  findingsTotal: { block: 1, warn: 0, hint: 5 },
  findingsCap: 2,
  unbuilt: 1,
}

const stage = (s: "brand" | "ux", over: object = {}) => ({ stage: s, status: "proposed", hash: "h", files: 2, changedSinceApproval: false, ...over })
const snapshot = (over: object = {}) => ({
  exists: true,
  stages: { brand: stage("brand"), ux: stage("ux") },
  counts: { screens: 1, components: 2, journeys: 1, tokens: 12, brandOptions: 0, gaps: 0 },
  blocking: 1, gaps: [], claims: [], overview, ...over,
})

let root: Root | null = null
const render = async () => {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<DesignList projectId="p1" />))
}
const q = (sel: string) => document.querySelector<HTMLElement>(sel)
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel))

beforeEach(() => { h.approve.mockClear(); h.unapprove.mockClear(); h.invalidate.mockClear() })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("DesignList", () => {
  it("shows a short empty state without buttons when there is no design", async () => {
    h.data = snapshot({ exists: false })
    await render()
    expect(q("[data-testid=design-empty]")).not.toBeNull()
    expect(q("[data-testid=design-list]")).toBeNull()
    expect(document.querySelectorAll("button").length).toBe(0)
  })

  it("lists the brand, components, screens, journeys and findings", async () => {
    h.data = snapshot()
    await render()
    expect(q("[data-testid=design-brand]")!.textContent).toContain("Calm and exact")
    expect(qa("[data-testid=design-component]").length).toBe(2)
    expect(qa("[data-testid=design-component-warning]").length).toBe(1)
    expect(q("[data-testid=design-component-warning]")!.title).toContain("hover, focus")
    const dots = qa("[data-testid=design-state-dots] [data-state]")
    expect(dots.map((d) => `${d.dataset.state}:${d.dataset.status}`)).toEqual(["ready:described", "loading:missing", "empty:notNeeded", "error:described", "edge:missing"])
    expect(dots[1]!.title).toBe("loading: нет")
    expect(q("[data-testid=design-screen-bound]")!.textContent).toBe("привязано 2/3")
    expect(q("[data-testid=design-screen-unbuilt]")).not.toBeNull()
    expect(q("[data-testid=design-screen-claim]")).not.toBeNull()
    expect(q("[data-testid=design-journey]")!.dataset.ok).toBe("true")
    const groups = qa("[data-testid=design-findings-group]")
    expect(groups.map((g) => g.dataset.severity)).toEqual(["block", "hint"])
    expect(groups[1]!.textContent).toContain("5")
    const first = q("[data-testid=design-finding]")!
    expect(first.textContent).toContain("states.missing")
    expect(first.textContent).toContain("screen:home")
    expect(first.textContent).toContain("Describe the loading state")
    // 2 shown of 6
    expect(q("[data-testid=design-findings-cap]")).not.toBeNull()
  })

  it("approves the stage that was clicked; an approved stage offers to revoke", async () => {
    h.data = snapshot({
      stages: { brand: stage("brand", { status: "approved", approvedAt: Date.UTC(2026, 11, 1) }), ux: stage("ux", { changedSinceApproval: true }) },
    })
    await render()
    expect(q("[data-stage=brand] [data-testid=design-approve]")).toBeNull()
    expect(q("[data-stage=ux] [data-testid=design-stage-status]")!.textContent).toBe("изменён после утверждения")
    await act(async () => void q("[data-stage=ux] [data-testid=design-approve]")!.click())
    expect(h.approve).toHaveBeenCalledWith({ projectId: "p1", stage: "ux" })
    expect(h.invalidate).toHaveBeenCalled()
    await act(async () => void q("[data-stage=brand] [data-testid=design-unapprove]")!.click())
    expect(h.unapprove).toHaveBeenCalledWith({ projectId: "p1", stage: "brand" })
  })

  it("disables approval of a stage with no files", async () => {
    h.data = snapshot({ stages: { brand: stage("brand", { files: 0 }), ux: stage("ux") } })
    await render()
    const brandBtn = q("[data-stage=brand] [data-testid=design-approve]") as HTMLButtonElement
    expect(brandBtn.disabled).toBe(true)
    expect(brandBtn.title).not.toBe("")
    expect((q("[data-stage=ux] [data-testid=design-approve]") as HTMLButtonElement).disabled).toBe(false)
  })
})
