// @vitest-environment jsdom
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getDefaultStore } from "jotai"
import { pendingConflictResolutionMessageAtom } from "../../atoms"
import { PreviewVersionBar } from "../preview-version-bar"
import type { PreviewVersionHandle } from "../use-preview-version"

const openCard = vi.hoisted(() => ({ current: null as unknown }))
vi.mock("../../../../lib/trpc", () => ({ trpc: { results: { forChat: { useQuery: () => ({ data: openCard.current }) } } } }))
vi.mock("../../../results/use-result-actions", () => ({ useResultActions: () => ({ busyId: null, conflicts: {}, accept: vi.fn(), reject: vi.fn(), rework: vi.fn(), askResolve: vi.fn(), openChat: vi.fn(), resolve: vi.fn(), openPassport: vi.fn() }) }))
vi.mock("../../stores/sub-chat-store", () => ({ useAgentSubChatStore: { getState: () => ({ activeSubChatId: "sub-1" }) } }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const status = { state: "version" as const, hasCopy: true, added: 279, removed: 31, files: 3, behind: 0, mainBranch: "trunk", fingerprint: "f", working: false }
const handle = (over: Partial<PreviewVersionHandle> = {}): PreviewVersionHandle => ({ status, pending: false, conflict: null, accept: vi.fn(), reject: vi.fn(), reopen: vi.fn(), ...over })

let root: Root | null = null
const resultCard = (over: Record<string, unknown> = {}) => ({ id: "r1", chatId: "c1", chatName: "Чат", projectId: "p", createdAt: 0, summary: "", files: 1, added: 1, removed: 0, state: "waiting", sizes: [], regions: {}, overlaps: [], shotsAt: 0, shotsFailed: false, retaking: false, madeUp: [], madeUpPending: 0, ...over })
afterEach(async () => {
  openCard.current = null
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})
async function render(node: React.ReactNode) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(node))
}
const text = () => document.body.textContent ?? ""
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((element) => element.textContent?.includes(label)) as HTMLButtonElement | undefined

describe("the preview's version strip", () => {
  it("says which site it shows, without git words, and offers accept and reject for a version with changes", async () => {
    const h = handle()
    await render(<PreviewVersionBar chatId="c1" working={false} version={h} compare={false} onToggleCompare={vi.fn()} />)
    expect(text()).toContain("Версия из этого чата · +279 −31")
    expect(text()).not.toMatch(/worktree|ветк[аиу] не опубликована/i)
    await act(async () => button("Принять в сайт")!.click())
    expect(h.accept).toHaveBeenCalledTimes(1)
    expect(button("Отклонить")).toBeDefined()
  })

  it("renders nothing for the main site, or for an unchanged version that is not behind", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: { ...status, state: "main", hasCopy: false, added: 0, removed: 0 } })} compare={false} onToggleCompare={vi.fn()} />)
    expect(document.querySelector('[data-testid="preview-version-bar"]')).toBeNull()
    await act(async () => root!.render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: { ...status, state: "unchanged", added: 0, removed: 0 } })} compare={false} onToggleCompare={vi.fn()} />))
    expect(document.querySelector('[data-testid="preview-version-bar"]')).toBeNull()
    await act(async () => root!.render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: { ...status, state: "unchanged", added: 0, removed: 0, behind: 1 } })} compare={false} onToggleCompare={vi.fn()} />))
    expect(document.querySelector('[data-testid="preview-version-bar"]')).not.toBeNull()
  })

  it("is one 32 px row with the actions on the right", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle()} compare={false} onToggleCompare={vi.fn()} />)
    const bar = document.querySelector('[data-testid="preview-version-bar"]') as HTMLElement
    expect(bar.className).toContain("h-8")
    const labels = Array.from(bar.querySelectorAll("button")).map((element) => element.textContent)
    expect(labels.slice(-2)).toEqual(["Отклонить", "Принять в сайт"])
  })

  it("while the agent works in its copy it says so and shows a progress line", async () => {
    await render(<PreviewVersionBar chatId="c1" working version={handle()} compare={false} onToggleCompare={vi.fn()} />)
    expect(text()).toContain("Агент работает")
    expect(document.querySelector('[class*="preview-progress"]')).not.toBeNull()
    await act(async () => root!.render(<PreviewVersionBar chatId="c1" working={false} version={handle()} compare={false} onToggleCompare={vi.fn()} />))
    expect(text()).not.toContain("Агент работает")
    expect(document.querySelector('[class*="preview-progress"]')).toBeNull()
  })

  it("«Что изменилось» appears only for an open result card that says more than the row", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle()} compare={false} onToggleCompare={vi.fn()} />)
    expect(button("Что изменилось")).toBeUndefined()
    openCard.current = resultCard({ summary: "" })
    await act(async () => root!.render(<PreviewVersionBar chatId="c1" working={false} version={handle()} compare={false} onToggleCompare={vi.fn()} />))
    expect(button("Что изменилось")).toBeUndefined()
    openCard.current = resultCard({ summary: "Поменял заголовок." })
    await act(async () => root!.render(<PreviewVersionBar chatId="c1" working={false} version={handle()} compare={false} onToggleCompare={vi.fn()} />))
    expect(button("Что изменилось")).toBeDefined()
  })

  it("says when the version is behind the main site", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: { ...status, behind: 2 } })} compare={false} onToggleCompare={vi.fn()} />)
    expect(text()).toContain("отстаёт от основного сайта")
  })

  it("compare is one toggle", async () => {
    const toggle = vi.fn()
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle()} compare={false} onToggleCompare={toggle} />)
    await act(async () => button("Было / Стало")!.click())
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it("a conflict is said plainly and the chat's agent is asked to resolve it", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle({ conflict: { fingerprint: "f", files: ["style.css"] } })} compare={false} onToggleCompare={vi.fn()} />)
    expect(text()).toContain("Эта версия конфликтует с основным сайтом")
    expect(button("Принять в сайт")).toBeUndefined()
    await act(async () => button("Попросить агента решить")!.click())
    const pending = getDefaultStore().get(pendingConflictResolutionMessageAtom)
    expect(pending?.subChatId).toBe("sub-1")
    expect(pending?.message).toContain("trunk")
  })

  it("an accepted version says so, a rejected one can be brought back", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: { ...status, state: "accepted", added: 0, removed: 0 } })} compare={false} onToggleCompare={vi.fn()} />)
    expect(text()).toContain("Принято в сайт")
    const h = handle({ status: { ...status, state: "rejected" } })
    await act(async () => root!.render(<PreviewVersionBar chatId="c1" working={false} version={h} compare={false} onToggleCompare={vi.fn()} />))
    expect(text()).toContain("Версия отклонена")
    await act(async () => button("Вернуть версию")!.click())
    expect(h.reopen).toHaveBeenCalledTimes(1)
  })
})

describe("the version strip of a project that adds work by itself", () => {
  const auto = { ...status, autoApply: true, applyError: null }
  it("has no accept or reject and is hidden without an error", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: auto })} compare={false} onToggleCompare={vi.fn()} />)
    expect(document.querySelector('[data-testid="preview-version-bar"]')).toBeNull()
  })
  it("says why the work did not go in and keeps «Попросить агента» for an overlap", async () => {
    const error = { code: "conflict" as const, conflicts: ["a.css"], at: 1, agentAsked: true }
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: { ...auto, applyError: error } })} compare={false} onToggleCompare={vi.fn()} />)
    expect(text()).toContain("Не добавилось: пересекается с тем, что уже есть в сайте (a.css). Агент сводит изменения.")
    expect(button("Попросить агента")).toBeDefined()
    expect(button("Принять в сайт")).toBeUndefined()
    expect(button("Отклонить")).toBeUndefined()
  })
  it("main-dirty waits quietly", async () => {
    await render(<PreviewVersionBar chatId="c1" working={false} version={handle({ status: { ...auto, applyError: { code: "main-dirty", conflicts: [], at: 1, agentAsked: false } } })} compare={false} onToggleCompare={vi.fn()} />)
    expect(text()).toContain("Ждёт: в основной папке есть несохранённые правки")
    expect(button("Попросить агента")).toBeUndefined()
  })
})
