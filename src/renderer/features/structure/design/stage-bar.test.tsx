// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { DesignOverview } from "../../../../shared/design-findings"
import { StageBar, stageBarModel, type StageStatus } from "./stage-bar"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const screen = (key: string, built: boolean) => ({ key, name: key, route: "/", app: "web", built, states: [], actions: { total: 0, bound: 0 }, blocking: 0, warnings: 0 })
const overview = (built: number, total: number) => ({ screens: Array.from({ length: total }, (_, i) => screen(`s${i}`, i < built)) }) as unknown as DesignOverview
const st = (over: Partial<StageStatus> = {}): StageStatus => ({ status: "proposed", changedSinceApproval: false, files: 2, ...over })
const stages = (brand: Partial<StageStatus> = {}, ux: Partial<StageStatus> = {}) => ({ brand: st(brand), ux: st(ux) })

let root: Root | null = null
const render = async (props: Partial<Parameters<typeof StageBar>[0]> = {}) => {
  const onOpen = vi.fn()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<StageBar overview={overview(4, 12)} stages={stages()} active="brand" onOpen={onOpen} {...props} />))
  return onOpen
}
const q = (sel: string) => document.querySelector<HTMLElement>(sel)

afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

describe("stageBarModel", () => {
  it("maps each stage to a state", () => {
    expect(stageBarModel(stages({ status: "approved" }, {}), overview(0, 0)).map((s) => s.state)).toEqual(["done", "review", "todo"])
    expect(stageBarModel(stages({ files: 0 }, { status: "approved", changedSinceApproval: true }), overview(0, 0)).map((s) => s.state)).toEqual(["todo", "changed", "todo"])
  })

  it("with the pipeline the layout step counts accepted screens, not screens with code", () => {
    expect(stageBarModel(stages(), overview(9, 12), { accepted: 4, total: 12 })[2]).toEqual({ id: "layout", state: "progress", progress: { built: 4, total: 12 } })
    expect(stageBarModel(stages(), overview(9, 12), { accepted: 12, total: 12 })[2]!.state).toBe("done")
    expect(stageBarModel(stages(), overview(0, 0), { accepted: 0, total: 0 })[2]).toEqual({ id: "layout", state: "todo" })
  })

  it("layout is progress built/total, done when all are built", () => {
    expect(stageBarModel(stages(), overview(4, 12))[2]).toEqual({ id: "layout", state: "progress", progress: { built: 4, total: 12 } })
    expect(stageBarModel(stages(), overview(3, 3))[2]!.state).toBe("done")
    expect(stageBarModel(stages(), overview(0, 0))[2]).toEqual({ id: "layout", state: "todo" })
  })
})

describe("StageBar", () => {
  it("shows the status words and progress", async () => {
    await render({ stages: stages({ status: "approved" }) })
    expect(q("[data-testid=design-stage-brand]")!.dataset.state).toBe("done")
    expect(q("[data-testid=design-stage-brand] svg")).not.toBeNull()
    expect(q("[data-testid=design-stage-screens]")!.textContent).toContain("на утверждении")
    expect(q("[data-testid=design-stage-layout]")!.textContent).toContain("4/12")
  })

  it("shows nothing numeric without screens", async () => {
    await render({ overview: overview(0, 0) })
    expect(q("[data-testid=design-stage-layout]")!.textContent).toBe("Вёрстка")
  })

  it("marks a stage changed after approval", async () => {
    await render({ stages: stages({ status: "approved", changedSinceApproval: true }) })
    const brand = q("[data-testid=design-stage-brand]")!
    expect(brand.dataset.state).toBe("changed")
    expect(brand.textContent).toContain("изменён")
    expect(brand.querySelector("[data-testid=design-stage-status]")!.className).toContain("amber")
  })

  it("counts accepted screens of all when the layout pipeline answers: «Вёрстка 4/12»", async () => {
    // 9 of 12 have code, but only 4 were accepted by the owner
    await render({ overview: overview(9, 12), pipeline: { accepted: 4, total: 12 } })
    expect(q("[data-testid=design-stage-layout]")!.textContent).toContain("4/12")
    expect(q("[data-testid=design-stage-layout]")!.dataset.state).toBe("progress")
    await act(async () => root!.unmount())
    root = null
    document.body.innerHTML = ""
    await render({ overview: overview(3, 3), pipeline: { accepted: 3, total: 3 } })
    expect(q("[data-testid=design-stage-layout]")!.dataset.state).toBe("done")
  })

  it("click opens the mode; the active step is marked", async () => {
    const onOpen = await render({ active: "screens" })
    expect(q("[data-testid=design-stage-screens]")!.getAttribute("aria-current")).toBe("step")
    expect(q("[data-testid=design-stage-brand]")!.getAttribute("aria-current")).toBeNull()
    await act(async () => void q("[data-testid=design-stage-layout]")!.click())
    expect(onOpen).toHaveBeenCalledWith("layout")
  })
})
