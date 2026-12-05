// @vitest-environment jsdom
/** A user message with attached documents (`data-file` parts) shows them as file cards above the text. */
import { Provider, createStore } from "jotai"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: { assets: { get: { useQuery: () => ({ data: null, isLoading: false }) } } }, trpcUntypedClient: { mutation: vi.fn() } }))
vi.mock("../../../dock/use-dock", () => ({ useDock: () => ({ openPanel: vi.fn() }) }))
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }))

import { AgentUserMessageBubble } from "../agent-user-message-bubble"
import { TooltipProvider } from "../../../../components/ui/tooltip"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  delete (window as unknown as Record<string, unknown>).goraChatFiles
})

describe("AgentUserMessageBubble", () => {
  it("shows attached documents as cards that open through the main process", async () => {
    const open = vi.fn(async () => ({ opened: true, path: "/cache/up123456/Бриф.pdf" }))
    ;(window as unknown as Record<string, unknown>).goraChatFiles = { open, saveAs: vi.fn(), reveal: vi.fn() }
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () =>
      root!.render(
        <Provider store={createStore()}>
          <AgentUserMessageBubble
            messageId="m1"
            textContent="Посмотри бриф"
            fileParts={[{ type: "data-file", data: { assetId: "up123456", filename: "Бриф.pdf", mediaType: "application/pdf", size: 4096 } }]}
          />
        </Provider>,
      ),
    )
    const card = document.querySelector("[data-chat-file-card]")!
    expect(card.textContent).toContain("Бриф.pdf")
    expect(card.textContent).toContain("4 КБ")
    expect(document.body.textContent).toContain("Посмотри бриф")
    const openButton = Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "Открыть на компьютере")!
    await act(async () => { openButton.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(open).toHaveBeenCalledWith({ assetId: "up123456", name: "Бриф.pdf", size: 4096 })
  })

  it("shows no card without document parts", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<Provider store={createStore()}><AgentUserMessageBubble messageId="m2" textContent="привет" /></Provider>))
    expect(document.querySelector("[data-chat-file-card]")).toBeNull()
  })

  it("hides the Telegram header for the model and shows a badge instead, with no numeric id", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<Provider store={createStore()}><TooltipProvider><AgentUserMessageBubble messageId="m3" textContent={"[Telegram · private chat · from Anna (owner, id 4242)]\nпривет из телеграма"} /></TooltipProvider></Provider>))
    expect(document.body.textContent).toContain("привет из телеграма")
    expect(document.body.textContent).not.toContain("[Telegram")
    expect(document.body.innerHTML).not.toContain("4242")
    const badge = document.querySelector("[data-telegram-origin]")!
    expect(badge.getAttribute("data-telegram-origin")).toBe("private")
    expect(badge.getAttribute("aria-label")).toContain("Telegram")
    expect(badge.getAttribute("aria-label")).not.toContain("4242")
  })

  it("shows no Telegram badge on an ordinary message", async () => {
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<Provider store={createStore()}><AgentUserMessageBubble messageId="m4" textContent="привет" /></Provider>))
    expect(document.querySelector("[data-telegram-origin]")).toBeNull()
  })
})
