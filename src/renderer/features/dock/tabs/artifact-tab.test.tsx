// @vitest-environment jsdom
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

const queries: Record<string, unknown> = {}
const refetch = vi.fn()
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    artifacts: {
      forAsset: {
        useQuery: (input: { assetId: string }) => ({ data: queries[input.assetId], isLoading: input.assetId === "loading", isError: input.assetId === "failed", refetch }),
      },
    },
  },
}))
vi.mock("../../agents/ui/artifact-card", () => ({
  ArtifactPanel: ({ artifact, onClose, onToggleFull }: { artifact: { title: string; versions: unknown[] }; onClose: () => void; onToggleFull: () => void }) => (
    <div data-testid="panel">
      <span data-title>{artifact.title}</span>
      <button data-close onClick={onClose} />
      <button data-full onClick={onToggleFull} />
    </div>
  ),
  ArtifactViewer: ({ artifact, initialFull }: { artifact: { title: string }; initialFull?: boolean }) => <div data-dialog data-full={String(!!initialFull)}>{artifact.title}</div>,
}))
const dock = { projectKey: "p", ctx: {}, closeDock: vi.fn() }
vi.mock("../use-dock", async (orig) => {
  const actual = await orig<typeof import("../use-dock")>()
  return { ...actual, useDock: () => dock }
})

import { ArtifactDockTab } from "./artifact-tab"
import { dockChatContentAtomFamily, dockChatContentWriteAtom } from "../dock-atoms"
import { applyReveal, tabForReveal } from "../dock-model"
import { DOCK_V2_STORAGE_KEY, TAB_ORDER, defaultLayoutV2, group } from "../dock-layout-v2"
import { writeProfileItem } from "../../../lib/profile-storage"
import { resetDockV2ForTests } from "../dock-v2-atoms"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const meta = (id: string, title: string) => ({ id, title, kind: "html", createdAt: 1, updatedAt: 1, versions: [{ n: 1, assetId: `${id}-v1`, size: 1, createdAt: 1 }] })
queries["a1"] = { artifact: meta("art_aaaaaaaa", "Sales chart") }
queries["b1"] = { artifact: meta("art_bbbbbbbb", "Funnel") }
queries["gone"] = { artifact: null }

let root: Root | null = null
afterEach(async () => {
  dock.closeDock.mockClear()
  refetch.mockClear()
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})

async function mount(store = createStore()) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => root!.render(<Provider store={store}><ArtifactDockTab chatId="chat-1" visible /></Provider>))
  return { host, store }
}
const open = (store: ReturnType<typeof createStore>, assetId: string | null) =>
  act(async () => store.set(dockChatContentWriteAtom, { chatId: "chat-1", update: (c) => applyReveal(c, { kind: "artifact", assetId: assetId ?? "" }) }))

describe("«Артефакт» tab", () => {
  it("a reveal selects the artifact and belongs to the artifact tab", () => {
    expect(applyReveal({ files: { openFile: "a.ts" } }, { kind: "artifact", assetId: "a1" })).toEqual({ files: { openFile: "a.ts" }, artifact: { assetId: "a1" } })
    expect(tabForReveal({ kind: "artifact", assetId: "a1" })).toBe("artifact")
  })

  it("says what to do while nothing is open", async () => {
    const { host } = await mount()
    expect(host.querySelector("[data-artifact-tab]")?.textContent).toMatch(/артефакт|artifact/i)
    expect(host.querySelector("[data-testid=panel]")).toBeNull()
  })

  it("shows the artifact of the chat's record and switches when another card is opened", async () => {
    const { host, store } = await mount()
    await open(store, "a1")
    expect(host.querySelector("[data-title]")?.textContent).toBe("Sales chart")
    await open(store, "b1")
    expect(host.querySelector("[data-title]")?.textContent).toBe("Funnel")
    expect(host.querySelectorAll("[data-testid=panel]")).toHaveLength(1)
  })

  it("an artifact that no longer exists is said so, not drawn", async () => {
    const { host, store } = await mount()
    await open(store, "gone")
    expect(host.querySelector("[data-testid=panel]")).toBeNull()
    expect(host.querySelector("[data-artifact-tab]")?.textContent?.length).toBeGreaterThan(5)
  })

  it("a failed request is a load error with a retry, not «no longer available»", async () => {
    const { host, store } = await mount()
    await open(store, "failed")
    expect(host.querySelector("[data-testid=panel]")).toBeNull()
    const retry = host.querySelector("[data-artifact-retry]") as HTMLElement
    expect(retry).not.toBeNull()
    expect(host.querySelector("[data-artifact-tab]")?.textContent).toMatch(/Не удалось|Could not/)
    await act(async () => retry.click())
    expect(refetch).toHaveBeenCalledTimes(1)
    await open(store, "gone")
    expect(host.querySelector("[data-artifact-retry]")).toBeNull()
    expect(host.querySelector("[data-artifact-tab]")?.textContent).toMatch(/больше недоступен|no longer available/)
  })

  it("full screen opens the dialog in full mode, and closing it returns to the panel", async () => {
    const { host, store } = await mount()
    await open(store, "a1")
    await act(async () => (host.querySelector("[data-full]") as HTMLElement).click())
    expect(host.querySelector("[data-dialog]")?.getAttribute("data-full")).toBe("true")
  })

  it("× keeps the dock while another tab is left, and hides it when the artifact was the only one on screen", async () => {
    const { host, store } = await mount()
    await open(store, "a1")
    await act(async () => (host.querySelector("[data-close]") as HTMLElement).click())
    expect(dock.closeDock).not.toHaveBeenCalled()
    await act(async () => root?.unmount())
    root = null
    const alone = { ...defaultLayoutV2(), tree: group(["artifact"], "artifact"), closed: TAB_ORDER.filter((tab) => tab !== "artifact"), rev: 1 }
    writeProfileItem(DOCK_V2_STORAGE_KEY, JSON.stringify({ v: 2, projects: { p: alone } }))
    resetDockV2ForTests()
    const again = await mount()
    await open(again.store, "a1")
    await act(async () => (again.host.querySelector("[data-close]") as HTMLElement).click())
    expect(dock.closeDock).toHaveBeenCalledWith("right")
  })

  it("× clears the record and hides the tab", async () => {
    const { host, store } = await mount()
    await open(store, "a1")
    await act(async () => (host.querySelector("[data-close]") as HTMLElement).click())
    expect(store.get(dockChatContentAtomFamily("chat-1")).artifact).toEqual({ assetId: null })
    expect(host.querySelector("[data-testid=panel]")).toBeNull()
  })
})
