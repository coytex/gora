// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../lib/jotai-store"
import { undoStackAtom } from "../agents/atoms"
import { ARCHIVED_PROJECTS_KEY, readIdSet, toggleId } from "./project-prefs"
import { useProjectArchive, type ProjectArchive } from "./use-project-archive"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const toastFn = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn() }))
vi.mock("sonner", () => ({ toast: toastFn }))
vi.mock("../../lib/i18n", () => ({ useT: () => (key: string) => key }))

let api: ProjectArchive
function Probe() { api = useProjectArchive(); return null }
let root: Root
let host: HTMLDivElement
beforeEach(async () => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  appStore.set(undoStackAtom, [])
  toastFn.mockReset(); toastFn.success.mockReset()
  await act(async () => root.render(<Provider store={appStore}><Probe /></Provider>))
})
afterEach(() => {
  for (const id of ["p1", "p2"]) toggleId(ARCHIVED_PROJECTS_KEY, id, false)
  act(() => root.unmount())
  host.remove()
})

describe("useProjectArchive", () => {
  it("archives with one undo toast and one ⌘Z entry; «Отменить» restores and removes the entry", () => {
    act(() => api.archiveProjects(["p1", "p2"]))
    expect(readIdSet(ARCHIVED_PROJECTS_KEY).has("p1")).toBe(true)
    expect(toastFn).toHaveBeenCalledTimes(1)
    expect(appStore.get(undoStackAtom)).toHaveLength(1)
    const action = (toastFn.mock.calls[0]![1] as { action: { label: string; onClick: () => void } }).action
    expect(action.label).toBe("macDock.projects.menu.undo")
    act(() => action.onClick())
    expect(readIdSet(ARCHIVED_PROJECTS_KEY).size).toBe(0)
    expect(appStore.get(undoStackAtom)).toHaveLength(0)
  })

  it("restores archived projects with a confirmation toast", () => {
    toggleId(ARCHIVED_PROJECTS_KEY, "p1", true)
    act(() => api.restoreProjects(["p1"]))
    expect(readIdSet(ARCHIVED_PROJECTS_KEY).has("p1")).toBe(false)
    expect(toastFn.success).toHaveBeenCalledTimes(1)
  })
})
