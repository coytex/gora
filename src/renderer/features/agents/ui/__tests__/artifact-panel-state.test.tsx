// @vitest-environment jsdom
/** What the owner chose in an artifact (source view) survives the panel being re-created, and the dialog opened from the dock returns to the panel. */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../contexts/WindowContext", () => ({ getWindowId: () => "main" }))
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }))
vi.mock("../../../../components/chat-markdown-renderer", () => ({ ChatMarkdownRenderer: () => null }))
vi.mock("../../../../components/mermaid-block", () => ({ MermaidBlock: () => null }))
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }))

import { ArtifactPanel, ArtifactViewer } from "../artifact-card"
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const artifact = {
  id: "art_aaaaaaaa", title: "Sales", kind: "html" as const, createdAt: 1, updatedAt: 2,
  versions: [{ n: 1, assetId: "v1", size: 5, createdAt: 1 }, { n: 2, assetId: "v2", size: 5, createdAt: 2 }],
}
let root: Root | null = null
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, text: async () => "<h1>hi</h1>" })))
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  vi.unstubAllGlobals()
})
async function mount(node: React.ReactNode, store = createStore()) {
  const host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  await act(async () => root!.render(<Provider store={store}>{node}</Provider>))
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))))
  return { host, store }
}

describe("artifact panel state", () => {
  it("keeps the source view when the panel is created again for the same artifact (dock tab <-> full screen)", async () => {
    const store = createStore()
    const first = await mount(<ArtifactPanel artifact={artifact} onClose={() => {}} onToggleFull={() => {}} />, store)
    await act(async () => (first.host.querySelector("[data-artifact-source-toggle]") as HTMLElement).click())
    expect(first.host.querySelector("[data-artifact-source]")?.textContent).toBe("<h1>hi</h1>")
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    const second = await mount(<ArtifactPanel artifact={artifact} onClose={() => {}} onToggleFull={() => {}} />, store)
    expect(second.host.querySelector("[data-artifact-source]")?.textContent).toBe("<h1>hi</h1>")
  })

  it("another artifact starts on the page, not the source", async () => {
    const store = createStore()
    const first = await mount(<ArtifactPanel artifact={artifact} onClose={() => {}} onToggleFull={() => {}} />, store)
    await act(async () => (first.host.querySelector("[data-artifact-source-toggle]") as HTMLElement).click())
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ""
    const other = await mount(<ArtifactPanel artifact={{ ...artifact, id: "art_bbbbbbbb" }} onClose={() => {}} onToggleFull={() => {}} />, store)
    expect(other.host.querySelector("[data-artifact-source]")).toBeNull()
  })

  it("the dialog opened from the dock panel: its full-screen button returns to the panel (closes it)", async () => {
    const onClose = vi.fn()
    await mount(<ArtifactViewer artifact={artifact} initialFull onClose={onClose} />)
    const button = document.body.querySelector("[data-artifact-fullscreen]") as HTMLElement
    expect(button.getAttribute("aria-pressed")).toBe("true")
    await act(async () => button.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("the dialog opened from a card (Hub) still toggles full screen itself", async () => {
    const onClose = vi.fn()
    await mount(<ArtifactViewer artifact={artifact} onClose={onClose} />)
    const button = document.body.querySelector("[data-artifact-fullscreen]") as HTMLElement
    expect(button.getAttribute("aria-pressed")).toBe("false")
    await act(async () => button.click())
    expect(onClose).not.toHaveBeenCalled()
    expect((document.body.querySelector("[data-artifact-fullscreen]") as HTMLElement).getAttribute("aria-pressed")).toBe("true")
  })
})
