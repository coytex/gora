// @vitest-environment jsdom
import { createStore, Provider } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { withPreset, DEFAULT_VIEWPORT } from "../../../../../shared/preview-viewport"
import { localPreviewUrlAtomFamily, previewViewportAtomFamily } from "../../atoms"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fakes = vi.hoisted(() => ({ onData: null as null | ((event: any) => void), enabled: true, toast: vi.fn() }))
vi.mock("../../../../lib/i18n", () => ({ useT: () => (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key) }))
vi.mock("sonner", () => ({ toast: fakes.toast }))
vi.mock("../../../../lib/trpc", () => ({
  trpc: { previewHost: { agentEvents: { useSubscription: (_input: unknown, options: { onData: (event: any) => void; enabled?: boolean }) => { fakes.onData = options.onData; fakes.enabled = options.enabled !== false } } } },
}))

import { useAgentPreviewRequests } from "../use-agent-preview-requests"

let root: Root
let host: HTMLDivElement
let store: ReturnType<typeof createStore>
const open = vi.fn()

function Probe({ chatId }: { chatId: string | null }) {
  useAgentPreviewRequests(chatId, open)
  return null
}
beforeEach(() => {
  store = createStore()
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  open.mockReset()
  fakes.toast.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const mount = async (chatId: string | null) => act(async () => root.render(<Provider store={store}><Probe chatId={chatId} /></Provider>))

describe("agent requests on the preview window", () => {
  it("shows the Preview tab and puts the address where the tab starts from", async () => {
    await mount("chat-1")
    act(() => fakes.onData!({ previewId: "chat-1", kind: "open", url: "http://localhost:5300/app" }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(store.get(localPreviewUrlAtomFamily("chat-1"))).toBe("http://localhost:5300/app")
  })

  it("carries the device size the agent chose, so the owner's switcher shows it", async () => {
    await mount("chat-1")
    const phone = withPreset(DEFAULT_VIEWPORT, "phone")
    act(() => fakes.onData!({ previewId: "chat-1", kind: "viewport", viewport: phone }))
    expect(store.get(previewViewportAtomFamily("chat-1")).preset).toBe("phone")
    expect(open).not.toHaveBeenCalled()
  })

  it("shows the label of a highlight for as long as the frame stays", async () => {
    await mount("chat-1")
    act(() => fakes.onData!({ previewId: "chat-1", kind: "highlight", label: "Broken button", ms: 5000 }))
    expect(fakes.toast).toHaveBeenCalledWith('chat.preview.agentNote:{"label":"Broken button"}', { duration: 5000 })
    act(() => fakes.onData!({ previewId: "chat-1", kind: "highlight", label: null, ms: 5000 }))
    expect(fakes.toast).toHaveBeenCalledTimes(1)
  })

  it("ignores another chat's preview and listens to nothing in a hub chat", async () => {
    await mount("chat-1")
    act(() => fakes.onData!({ previewId: "chat-2", kind: "open", url: "http://localhost:5300/" }))
    expect(open).not.toHaveBeenCalled()
    expect(store.get(localPreviewUrlAtomFamily("chat-2"))).not.toBe("http://localhost:5300/")
    await mount(null)
    expect(fakes.enabled).toBe(false)
  })
})
