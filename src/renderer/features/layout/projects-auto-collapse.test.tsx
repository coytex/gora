// @vitest-environment jsdom
import { atom, createStore, Provider, useAtom } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"

import { chatDockFitAtom, dockProjectsFitOptionsAtom } from "../dock/dock-fit-atoms"
import { defaultDockState, fitLayout, resolveDock, type DockFit, type FitOptions } from "../dock/dock-model"
import {
  INITIAL_PROJECTS_FOLD,
  foldAfterFit,
  foldAfterSidebarChange,
  projectsFitOptions,
  useProjectsAutoCollapse,
} from "./projects-auto-collapse"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fitAtom = chatDockFitAtom as unknown as ReturnType<typeof atom<DockFit | null>>
const optionsAtom = dockProjectsFitOptionsAtom as unknown as ReturnType<typeof atom<FitOptions>>

/** The view with the right dock open, as fitLayout sees it */
function openView() {
  const state = defaultDockState()
  return resolveDock({ ...state, layout: { ...state.layout, right: { ...state.layout.right, open: true } } }, { hasWorktree: true })
}

describe("pure steps", () => {
  it("folds when the fit asks and unfolds when it stops asking", () => {
    const folded = foldAfterFit(INITIAL_PROJECTS_FOLD, { level: "B", autoCollapseProjects: true })
    expect(folded).toEqual({ autoCollapsed: true, userExpanded: false })
    expect(foldAfterFit(folded, { level: "A", autoCollapseProjects: false })).toEqual(INITIAL_PROJECTS_FOLD)
    expect(foldAfterFit(folded, null)).toEqual(INITIAL_PROJECTS_FOLD)
  })

  it("the owner's toggle while folded brings the list back and is not folded over again", () => {
    const folded = { autoCollapsed: true, userExpanded: false }
    const { fold, reopen } = foldAfterSidebarChange(folded, true, false)
    expect(reopen).toBe(true)
    expect(fold).toEqual({ autoCollapsed: false, userExpanded: true })
    // A fit computed before the owner's choice cannot fold it again
    expect(foldAfterFit(fold, { level: "B", autoCollapseProjects: true })).toEqual(fold)
    // Room again: the choice lapses
    expect(foldAfterFit(fold, { level: "A", autoCollapseProjects: false })).toEqual(INITIAL_PROJECTS_FOLD)
  })

  it("closing the list by hand forgets the fold", () => {
    expect(foldAfterSidebarChange({ autoCollapsed: false, userExpanded: true }, true, false)).toEqual({
      fold: INITIAL_PROJECTS_FOLD,
      reopen: false,
    })
  })

  it("offers the width only while the owner keeps the list open", () => {
    expect(projectsFitOptions(INITIAL_PROJECTS_FOLD, false, 256)).toEqual({})
    expect(projectsFitOptions({ autoCollapsed: true, userExpanded: false }, true, 256)).toEqual({
      projectsWidth: 256,
      projectsAutoCollapsed: true,
      projectsUserExpanded: false,
    })
  })

  it("with fitLayout: B folds at R 600 with a 256 list, comes back only with 40 px to spare", () => {
    const view = openView()
    const chatMin = 400
    const first = fitLayout(600, 800, chatMin, view, projectsFitOptions(INITIAL_PROJECTS_FOLD, true, 256))
    expect(first.level).toBe("B")
    const fold = foldAfterFit(INITIAL_PROJECTS_FOLD, first)
    expect(fold.autoCollapsed).toBe(true)
    // Folded, the row is R + 256. 720 + 256 + 39 is not enough to unfold, + 40 is
    const opts = projectsFitOptions(fold, true, 256)
    expect(foldAfterFit(fold, fitLayout(720 + 256 + 39, 800, chatMin, view, opts)).autoCollapsed).toBe(true)
    expect(foldAfterFit(fold, fitLayout(720 + 256 + 40, 800, chatMin, view, opts)).autoCollapsed).toBe(false)
  })
})

describe("useProjectsAutoCollapse", () => {
  let root: Root | null = null
  afterEach(() => {
    act(() => root?.unmount())
    root = null
  })

  let renders = 0
  function Harness({ out }: { out: { collapsed?: boolean; open?: boolean } }) {
    renders++
    const [open, setOpen] = useAtom(sidebarAtom)
    const collapsed = useProjectsAutoCollapse({ sidebarOpen: open, setSidebarOpen: setOpen, applicable: true, width: 256 })
    out.collapsed = collapsed
    out.open = open
    return null
  }
  const sidebarAtom = atom(true)

  async function mount() {
    const store = createStore()
    const out: { collapsed?: boolean; open?: boolean } = {}
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () =>
      root!.render(
        <Provider store={store}>
          <Harness out={out} />
        </Provider>,
      ),
    )
    return { store, out }
  }

  it("folds on level B, keeps the saved state, and the owner's toggle brings it back", async () => {
    const { store, out } = await mount()
    expect(store.get(optionsAtom)).toEqual({ projectsWidth: 256, projectsAutoCollapsed: false, projectsUserExpanded: false })

    await act(async () => store.set(fitAtom, { level: "B", autoCollapseProjects: true } as DockFit))
    expect(out.collapsed).toBe(true)
    expect(out.open).toBe(true)
    expect(store.get(optionsAtom)).toMatchObject({ projectsAutoCollapsed: true })

    // ⌘\ flips the saved state to false: that is a request to bring the list back
    await act(async () => store.set(sidebarAtom, false))
    expect(out.open).toBe(true)
    expect(out.collapsed).toBe(false)
    expect(store.get(optionsAtom)).toMatchObject({ projectsAutoCollapsed: false, projectsUserExpanded: true })
  })

  it("a new fit with the same level and fold (a resize frame) does not re-render", async () => {
    const { store, out } = await mount()
    await act(async () => store.set(fitAtom, { level: "B", autoCollapseProjects: true, row: 700 } as DockFit))
    expect(out.collapsed).toBe(true)
    const before = renders
    await act(async () => store.set(fitAtom, { level: "B", autoCollapseProjects: true, row: 690 } as DockFit))
    await act(async () => store.set(fitAtom, { level: "B", autoCollapseProjects: true, row: 680 } as DockFit))
    expect(renders).toBe(before)
    await act(async () => store.set(fitAtom, { level: "A", autoCollapseProjects: false, row: 1200 } as DockFit))
    expect(renders).toBeGreaterThan(before)
    expect(out.collapsed).toBe(false)
  })

    it("gives the list back when no chat is on screen", async () => {
    const { store, out } = await mount()
    await act(async () => store.set(fitAtom, { level: "B", autoCollapseProjects: true } as DockFit))
    expect(out.collapsed).toBe(true)
    await act(async () => store.set(fitAtom, null))
    expect(out.collapsed).toBe(false)
  })
})
