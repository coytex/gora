// @vitest-environment jsdom
import { Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appStore } from "../../lib/jotai-store"
import { desktopViewAtom, mainSidebarFoldedAtom, rootViewAtom, selectedAgentChatIdAtom, undoStackAtom } from "../agents/atoms"
import { globalSearchOpenAtom } from "../search/global-search-state"
import { useWorkspaceHotkeys } from "./use-workspace-hotkeys"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const restore = vi.hoisted(() => ({ mutate: vi.fn(), mutateAsync: vi.fn(async () => ({})) }))
vi.mock("../../lib/trpc", () => ({
  trpc: { useUtils: () => ({ chats: { list: { invalidate: vi.fn() }, listArchived: { invalidate: vi.fn() } }, projects: { list: { invalidate: vi.fn() } } }), chats: { restore: { useMutation: () => restore } } },
}))

function Host() {
  useWorkspaceHotkeys()
  return <div><div className="gora-main-surface"><input type="search" id="page-search" /></div></div>
}
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  restore.mutate.mockReset()
  appStore.set(rootViewAtom, "workspace")
  appStore.set(selectedAgentChatIdAtom, "chat-1")
  appStore.set(undoStackAtom, [])
  appStore.set(desktopViewAtom, null)
  appStore.set(globalSearchOpenAtom, false)
  appStore.set(mainSidebarFoldedAtom, false)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const mount = () => act(async () => root.render(<Provider store={appStore}><Host /></Provider>))
const press = (init: KeyboardEventInit) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })))

describe("useWorkspaceHotkeys", () => {
  it("⌘Z restores the last archived chat and takes it off the undo stack", async () => {
    appStore.set(undoStackAtom, [{ type: "workspace", chatId: "c9", timeoutId: setTimeout(() => {}, 1) } as never])
    await mount()
    await press({ key: "z", metaKey: true })
    expect(restore.mutate).toHaveBeenCalledWith({ id: "c9" }, expect.anything())
    expect(appStore.get(undoStackAtom)).toEqual([])
  })

  it("⌘K opens the global search and leaves the open chat and the mode alone; a second ⌘K closes it", async () => {
    await mount()
    await press({ key: "k", code: "KeyK", metaKey: true })
    expect(appStore.get(globalSearchOpenAtom)).toBe(true)
    expect(appStore.get(selectedAgentChatIdAtom)).toBe("chat-1")
    expect(appStore.get(rootViewAtom)).toBe("workspace")
    await press({ key: "k", code: "KeyK", metaKey: true })
    expect(appStore.get(globalSearchOpenAtom)).toBe(false)
  })

  it("⌘K from Space opens it in Space (no switch to Code, the sidebar stays folded) and Ctrl+K works as well", async () => {
    appStore.set(rootViewAtom, "dashboard")
    appStore.set(mainSidebarFoldedAtom, true)
    await mount()
    await press({ key: "k", code: "KeyK", ctrlKey: true })
    expect(appStore.get(globalSearchOpenAtom)).toBe(true)
    expect(appStore.get(rootViewAtom)).toBe("dashboard")
    expect(appStore.get(mainSidebarFoldedAtom)).toBe(true)
  })

  it("⌘K leaves Settings alone and, in Space, the editors keep their own", async () => {
    appStore.set(desktopViewAtom, "settings")
    await mount()
    await press({ key: "k", code: "KeyK", metaKey: true })
    expect(appStore.get(desktopViewAtom)).toBe("settings")
    expect(appStore.get(globalSearchOpenAtom)).toBe(false)
    appStore.set(desktopViewAtom, null)
    appStore.set(rootViewAtom, "dashboard")
    const editor = document.createElement("div")
    editor.setAttribute("contenteditable", "true")
    host.appendChild(editor)
    await act(async () => void editor.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "k", code: "KeyK", metaKey: true })))
    expect(appStore.get(rootViewAtom)).toBe("dashboard")
    expect(appStore.get(globalSearchOpenAtom)).toBe(false)
  })
})
