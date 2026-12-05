import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"
const mocks = vi.hoisted(() => ({ query: { data: [] as unknown[], isLoading: false, error: null as Error | null } }))
vi.mock("../../lib/trpc", () => ({
  trpc: { useUtils: () => ({ spaceLibrary: { commentsList: { invalidate: vi.fn() } } }), spaceLibrary: { commentsList: { useQuery: () => mocks.query } } }, trpcClient: {},
}))
import { PageComments, PageCommentCard, filterPageComments, type PageComment } from "./page-comments"
const comment: PageComment = { id: "comment", entryId: "page", body: "Уточнить вывод", quote: "Исходная цитата", from: 3, to: 18, revision: 2, resolved: false, createdAt: new Date("2026-10-12T12:00:00Z") }
const actions = { onResolve: () => {}, onDelete: () => {}, pending: false }
// Card actions are icon buttons with tooltips: render inside the app's tooltip provider.
const card = (node: React.ReactElement) => renderToStaticMarkup(<TooltipProvider>{node}</TooltipProvider>)

describe("personal page comments", () => {
  it("keeps deleted comments out of active and resolved lists, with a dedicated recovery action", () => {
    const deleted = { ...comment, id: "deleted", deletedAt: new Date() }
    const resolved = { ...comment, id: "resolved", resolved: true }
    expect(filterPageComments([comment, resolved, deleted], "open").map(item => item.id)).toEqual(["comment"])
    expect(filterPageComments([comment, resolved, deleted], "resolved").map(item => item.id)).toEqual(["resolved"])
    expect(filterPageComments([comment, resolved, deleted], "deleted").map(item => item.id)).toEqual(["deleted"])
    const restore = vi.fn()
    const html = card(<PageCommentCard comment={deleted} revision={2} {...actions} onRestore={restore} onAsk={() => {}} />)
    expect(html).toContain('aria-label="Восстановить комментарий"')
    expect(html).not.toContain("Спросить ИИ")
    expect(html).not.toContain("Удалить комментарий")
    expect(restore).not.toHaveBeenCalled()
  })

  it("shows the stored quote honestly when its original revision is stale", () => {
    const html = card(<PageCommentCard comment={comment} revision={3} {...actions} />)
    expect(html).toContain("Исходная цитата")
    expect(html).toContain("Запись изменена после комментария")
    expect(html).toContain("Уточнить вывод")
    expect(html).not.toContain('href=')
  })
  it("offers draft-only AI assistance and a resolved comment can be reopened", () => {
    const ask = vi.fn()
    const html = card(<PageCommentCard comment={{ ...comment, resolved: true }} revision={2} {...actions} onAsk={ask} />)
    expect(html).toContain('aria-label="Вернуть в открытые"')
    expect(html).toContain('aria-label="Спросить ИИ"')
    expect(html).not.toContain("Запись изменена")
    expect(ask).not.toHaveBeenCalled()
  })
  it("does not pretend a general page note is anchored to a selection", () => {
    const html = card(<PageCommentCard comment={{ ...comment, quote: null, from: null, to: null }} revision={9} {...actions} />)
    expect(html).not.toContain("blockquote")
    expect(html).not.toContain("Запись изменена")
  })
  it("shows personal empty state and selection quote without collaboration controls", () => {
    mocks.query = { data: [], isLoading: false, error: null }
    const html = renderToStaticMarkup(<PageComments entryId="page" revision={2} selection={{ from: 3, to: 18, text: "Исходная цитата" }} onClose={() => {}} />)
    expect(html).toContain("Личные комментарии")
    expect(html).toContain("Исходная цитата")
    expect(html).toContain("Комментариев пока нет")
    expect(html).toContain("Убрать цитату")
    expect(html).not.toContain("Пригласить")
  })
  it("reports loading failure instead of an empty successful list", () => {
    mocks.query = { data: [], isLoading: false, error: new Error("offline") }
    const html = renderToStaticMarkup(<PageComments entryId="page" revision={2} onClose={() => {}} />)
    expect(html).toContain("Не удалось загрузить комментарии")
    expect(html).not.toContain("Комментариев пока нет")
  })
})
