import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ data: undefined as undefined | { available: boolean; enabled: boolean } }))
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ telegram: { mirror: { invalidate: () => {} } } }),
    telegram: { mirror: { useQuery: () => ({ data: f.data }) }, setMirror: { useMutation: () => ({ mutate: () => {}, isPending: false }) } },
  },
}))

import { TooltipProvider } from "../../../components/ui/tooltip"
import { TelegramMirrorToggle } from "./telegram-mirror-toggle"

const render = (chatId: string | null = "c1") => renderToStaticMarkup(<TooltipProvider><TelegramMirrorToggle chatId={chatId} /></TooltipProvider>)

describe("«Ответы в Telegram» switch in the chat header", () => {
  it("is not there while the Telegram bot is off or the state is unknown", () => {
    f.data = undefined
    expect(render()).toBe("")
    f.data = { available: false, enabled: false }
    expect(render()).toBe("")
    f.data = { available: true, enabled: false }
    expect(render(null)).toBe("")
  })

  it("is one icon button named by its tooltip, pressed while the chat mirrors", () => {
    f.data = { available: true, enabled: false }
    const off = render()
    expect(off).toContain("data-telegram-mirror")
    expect(off).toContain('aria-label="Ответы в Telegram"')
    expect(off).toContain("<svg")
    expect(off).toContain('aria-pressed="false"')
    f.data = { available: true, enabled: true }
    expect(render()).toContain('aria-pressed="true"')
  })

  it("names its state in the tooltip and tints the icon while on", () => {
    f.data = { available: true, enabled: false }
    const off = render()
    expect(off).not.toContain("text-primary")
    f.data = { available: true, enabled: true }
    const on = render()
    expect(on).toContain('aria-label="Ответы в Telegram: включено"')
    expect(on).toContain("text-primary")
  })
})
