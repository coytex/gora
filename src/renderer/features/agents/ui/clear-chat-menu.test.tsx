import React from "react"
import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
vi.mock("../lib/chat-history-client", () => ({ clearChatHistory: () => Promise.resolve() }))
import { TooltipProvider } from "../../../components/ui/tooltip"
import { ChatClear, Trash2 } from "../../../icons/gora"
import { ClearChatMenu } from "./clear-chat-menu"

const render = (id: string | null = "s1") => renderToStaticMarkup(<TooltipProvider><ClearChatMenu subChatId={id} /></TooltipProvider>)
const icon = (el: React.ReactElement) => renderToStaticMarkup(el)

describe("«Очистить чат» button", () => {
  it("is a trash can named «Очистить чат», not the old chat-with-x", () => {
    const html = render()
    expect(html).toContain("data-clear-chat")
    expect(html).toContain(icon(<Trash2 />))
    expect(html).not.toContain(icon(<ChatClear />))
  })
  it("is absent without a sub-chat", () => {
    expect(render(null)).toBe("")
  })
})

describe("Hub chat header", () => {
  const hub = readFileSync(new URL("../../dashboard/hub-chat-view.tsx", import.meta.url), "utf8")
  const inner = readFileSync(new URL("../main/chat-view-inner.tsx", import.meta.url), "utf8")
  it("holds the Telegram and clear buttons in its own row, not floating over the feed", () => {
    const row = hub.slice(hub.indexOf("gora-drag-region grid"), hub.indexOf("<ChatView"))
    expect(row).toContain("data-hub-chat-actions")
    expect(row).toContain("<TelegramMirrorToggle")
    expect(row).toContain("<ClearChatMenu")
    expect(inner).not.toContain("<ClearChatMenu")
    expect(inner).not.toContain("<TelegramMirrorToggle")
  })
})
