// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ResultCard } from "../result-card"

vi.mock("../../../lib/trpc", () => ({ trpc: { macMirror: { projects: { useQuery: () => ({ data: [] }) }, applyForChat: { useQuery: () => ({ data: null }) } }, results: { picture: { useQuery: () => ({ data: null, isLoading: false }) } } } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const base = { id: "r1", chatId: "c1", chatName: "Чат", projectId: "p", createdAt: 0, summary: "Поменял заголовок.", files: 1, added: 1, removed: 0, state: "waiting", sizes: [], regions: {}, overlaps: [], shotsAt: 0, shotsFailed: false, retaking: false, madeUp: [], madeUpPending: 0 }
const handlers = () => ({ busy: false, conflict: false, showChat: true, onAccept: vi.fn(), onReject: vi.fn(), onUndo: vi.fn(), onRework: vi.fn(), onAskResolve: vi.fn(), onOpenChat: vi.fn(), onResolve: vi.fn(), onOpenPassport: vi.fn() })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})
async function render(card: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const h = handlers()
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<ResultCard card={card as never} {...h} {...extra} />))
  return h
}
const text = () => document.body.textContent ?? ""
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((element) => element.textContent?.includes(label)) as HTMLButtonElement | undefined

describe("ResultCard with automatic adding", () => {
  it("an added card reads «В сайте» with one «Отменить» and no accept or reject", async () => {
    const h = await render({ ...base, state: "accepted", applied: { at: 1, auto: true } }, { autoApply: true })
    expect(text()).toContain("В сайте")
    expect(button("Принять")).toBeUndefined()
    expect(button("Отклонить")).toBeUndefined()
    await act(async () => button("Отменить")!.click())
    expect(h.onUndo).toHaveBeenCalledTimes(1)
  })
  it("an undone card reads «Отменено»", async () => {
    await render({ ...base, state: "rejected", undoneAt: 5 }, { autoApply: true })
    expect(text()).toContain("Отменено")
    expect(text()).not.toContain("Отклонено")
    expect(button("Отменить")).toBeUndefined()
  })
  it("a waiting card of such a project: «Не в сайте», «Добавить в сайт», no reject, no promise", async () => {
    await render(base, { autoApply: true })
    expect(button("Добавить в сайт")).toBeDefined()
    expect(button("Отклонить")).toBeUndefined()
    expect(text()).toContain("Не в сайте")
    expect(text()).not.toContain("Ждёт решения")
  })
  it("an apply error replaces the quiet line", async () => {
    await render({ ...base, applyError: { code: "failed", conflicts: [], message: "диск полон", at: 1, agentAsked: false } }, { autoApply: true })
    expect(text()).toContain("Не добавилось: диск полон")
    expect(text()).not.toContain("Добавится в сайт сама")
  })
  it("a manual project stays as before", async () => {
    await render(base)
    expect(button("Принять")).toBeDefined()
    expect(button("Отклонить")).toBeDefined()
    expect(text()).not.toContain("Добавится в сайт сама")
  })
})
