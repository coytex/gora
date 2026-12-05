// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({ del: [] as unknown[], ctx: [] as unknown[], clear: [] as unknown[], undo: [] as unknown[] }))

vi.mock("../../../lib/i18n", async () => {
  const { createTranslator } = await import("../../../../shared/i18n")
  const { catalogs } = await import("../../../../shared/i18n/catalogs")
  const translate = createTranslator(catalogs)
  const t = (key: string, params?: Record<string, string | number>) => translate("ru", key, params)
  return { useT: () => t, translate: t, currentIntlLocale: () => "ru-RU" }
})
vi.mock("../../../lib/trpc", () => ({
  trpcClient: {
    chats: {
      deleteMessages: { mutate: async (input: unknown) => { calls.del.push(input); return { revision: 2, removedIds: ["u1"], updated: [], undo: { token: "tok", kind: "delete", expiresAt: Date.now() + 10_000 } } } },
      setMessagesInContext: { mutate: async (input: unknown) => { calls.ctx.push(input); return { revision: 3, removedIds: [], updated: [{ id: "u1", metadata: { contextExcluded: true } }] } } },
      clearHistory: { mutate: async (input: unknown) => { calls.clear.push(input); return { revision: 4, removedIds: [], updated: [], undo: { token: "t2", kind: "restart", expiresAt: Date.now() + 10_000 } } } },
      undoHistoryChange: { mutate: async (input: unknown) => { calls.undo.push(input); return {} } },
    },
  },
}))
const toastMock = vi.hoisted(() => Object.assign(vi.fn(() => "toast-id"), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn() }))
vi.mock("sonner", () => ({ toast: toastMock }))

import { TooltipProvider } from "../../../components/ui/tooltip"
import { MessageHistoryButtons, NotInContextRow } from "./message-history-buttons"
import { ClearChatMenu } from "./clear-chat-menu"
import { applyHistoryPatch, onChatHistoryEvent, type HistoryEvent } from "../lib/chat-history-client"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
}

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  for (const list of Object.values(calls)) list.length = 0
  toastMock.mockClear()
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = "" })

const show = (node: React.ReactNode) => act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>))
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click() })
const flush = () => act(async () => { await Promise.resolve() })
const byLabel = (label: string) => host.querySelector(`button[aria-label="${label}"]`)
const bodyButton = (text: string) => Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.includes(text))

describe("applyHistoryPatch", () => {
  it("drops the removed messages and swaps the metadata of the changed ones", () => {
    const messages = [{ id: "a", metadata: { x: 1 } }, { id: "b" }, { id: "c", metadata: { sessionId: "s" } }]
    const next = applyHistoryPatch(messages, { removedIds: ["b"], updated: [{ id: "c", metadata: { contextExcluded: true } }] })
    expect(next).toEqual([{ id: "a", metadata: { x: 1 } }, { id: "c", metadata: { contextExcluded: true } }])
    expect(next[0]).toBe(messages[0])
  })
})

describe("message hover actions", () => {
  it("«Убрать из контекста» marks the message and tells the open view", async () => {
    const events: HistoryEvent[] = []
    const off = onChatHistoryEvent("sub-1", (event) => events.push(event))
    await show(<MessageHistoryButtons subChatId="sub-1" messageId="u1" role="user" excluded={false} />)
    await click(byLabel("Убрать из контекста"))
    await flush()
    off()
    expect(calls.ctx).toEqual([{ subChatId: "sub-1", messageIds: ["u1"], inContext: false }])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: "patch", patch: { updated: [{ id: "u1", metadata: { contextExcluded: true } }] } })
  })

  it("an excluded message offers to come back", async () => {
    await show(<MessageHistoryButtons subChatId="sub-1" messageId="u1" role="user" excluded />)
    await click(byLabel("Вернуть в контекст"))
    await flush()
    expect(calls.ctx).toEqual([{ subChatId: "sub-1", messageIds: ["u1"], inContext: true }])
  })

  it("«Удалить» asks first; the choice decides the scope, and the toast offers «Отменить»", async () => {
    await show(<MessageHistoryButtons subChatId="sub-1" messageId="u1" role="user" excluded={false} />)
    await click(byLabel("Удалить"))
    expect(calls.del).toEqual([])
    expect(document.body.querySelector("[data-message-delete-confirm]")).not.toBeNull()
    await click(bodyButton("Вместе с ответом"))
    await flush()
    expect(calls.del).toEqual([{ subChatId: "sub-1", messageIds: ["u1"], scope: "pair" }])
    const [title, options] = toastMock.mock.calls[0] as unknown as [string, { duration: number; action: { label: string; onClick: () => void } }]
    expect(title).toBe("Удалено")
    expect(options.duration).toBe(10_000)
    expect(options.action.label).toBe("Отменить")
    await act(async () => { options.action.onClick() })
    await flush()
    expect(calls.undo).toEqual([{ token: "tok" }])
  })

  it("an answer is deleted «вместе с вопросом»; the single choice stays a single delete", async () => {
    await show(<MessageHistoryButtons subChatId="sub-1" messageId="a1" role="assistant" excluded={false} />)
    await click(byLabel("Удалить"))
    expect(bodyButton("Вместе с вопросом")).toBeDefined()
    await click(bodyButton("Только это"))
    await flush()
    expect(calls.del).toEqual([{ subChatId: "sub-1", messageIds: ["a1"], scope: "message" }])
  })

  it("the marker row says so and brings the message back", async () => {
    await show(<NotInContextRow subChatId="sub-1" messageId="u1" />)
    expect(host.textContent).toContain("не в контексте")
    await click(Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Вернуть"))
    await flush()
    expect(calls.ctx).toEqual([{ subChatId: "sub-1", messageIds: ["u1"], inContext: true }])
  })
})

describe("«Очистить чат»", () => {
  it("one compact confirm with two choices", async () => {
    await show(<ClearChatMenu subChatId="sub-1" />)
    await click(byLabel("Очистить чат"))
    const confirm = document.body.querySelector("[data-clear-chat-confirm]")!
    expect(confirm.textContent).toContain("Начать заново")
    expect(confirm.textContent).toContain("История останется видна, агент её не помнит")
    expect(confirm.textContent).toContain("Удалить всю историю")
    await click(bodyButton("Начать заново"))
    await flush()
    expect(calls.clear).toEqual([{ subChatId: "sub-1", mode: "restart" }])
    expect((toastMock.mock.calls[0] as unknown[])[0]).toBe("Начато заново")
  })

  it("«Удалить всю историю» deletes", async () => {
    await show(<ClearChatMenu subChatId="sub-1" />)
    await click(byLabel("Очистить чат"))
    await click(bodyButton("Удалить всю историю"))
    await flush()
    expect(calls.clear).toEqual([{ subChatId: "sub-1", mode: "delete" }])
  })
})
