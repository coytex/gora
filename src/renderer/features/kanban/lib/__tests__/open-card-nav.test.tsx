// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { createStore, Provider } from "jotai"
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { selectedAgentChatIdAtom, desktopViewAtom, rootViewAtom, showNewChatFormAtom } from "../../../agents/atoms"

vi.mock("../../../gora-agents/use-agent-actions", () => ({ useOpenAgentChat: () => async () => false }))

describe("the board card click lands in the chat (the same open path as the sidebar)", () => {
  it("leaves the board and the dashboard, selects the chat", async () => {
    const { useOpenChat } = await import("../../../sidebar/use-open-chat")
    const { openBoardCard } = await import("../open-card")
    const store = createStore()
    store.set(desktopViewAtom, "board" as never)
    store.set(rootViewAtom, "dashboard" as never)
    let open: ((id: string) => Promise<void>) | null = null
    function Probe() {
      open = useOpenChat()
      return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement("div"))
    await act(async () => root.render(React.createElement(Provider, { store }, React.createElement(Probe))))
    await act(async () => {
      openBoardCard({ id: "c1", chatId: "c1" }, { openChat: (id) => void open!(id), openDraft: () => {} })
    })
    expect(store.get(selectedAgentChatIdAtom)).toBe("c1")
    expect(store.get(desktopViewAtom)).toBeNull()
    expect(store.get(rootViewAtom)).toBe("workspace")
    expect(store.get(showNewChatFormAtom)).toBe(false)
  })
})
