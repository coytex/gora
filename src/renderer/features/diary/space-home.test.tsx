import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "../../components/ui/tooltip"

const mocks = vi.hoisted(() => ({
  overview: vi.fn(), spaces: vi.fn(),
  data: { items: [] as unknown[], total: 0, nextOffset: null as number | null },
  error: null as Error | null,
  loading: false,
}))
vi.mock("../../lib/trpc", () => ({
  trpcClient: {},
  trpc: {
    useUtils: () => ({}),
    spaceLibrary: { overview: { useQuery: (...args: unknown[]) => { mocks.overview(...args); return { data: mocks.data, error: mocks.error, isLoading: mocks.loading, isFetching: false, refetch: vi.fn() } } } },
    diary: { spacesList: { useQuery: (...args: unknown[]) => { mocks.spaces(...args); return { data: [{ id: "space", name: "Мои записи" }] } } } },
  },
}))

import { pagesWord, SpaceHome, SpaceSourceRow, sourceStatus } from "./space-home"

const callbacks = { onOpen: vi.fn(), onCreate: vi.fn(async () => {}), onOpenChat: vi.fn() }
const page = { id: "page", title: "Разобрать идею", spaceId: "space", folderId: null, revision: 3, isFavorite: 1, isPinned: 0, updatedAt: new Date("2026-10-12T12:00:00Z"), parentEntryId: null, lastOpenedAt: null }

beforeEach(() => { vi.clearAllMocks(); mocks.data = { items: [], total: 0, nextOffset: null }; mocks.error = null; mocks.loading = false })

describe("personal space home", () => {
  it("restores trashed sources without offering actions that require a live source", () => {
    const restore = vi.fn()
    const source = { id: "source", spaceId: "space", name: "Материалы.pdf", kind: "file", mimeType: "application/pdf", size: 1200, url: null, assetId: null, extractionStatus: "unsupported", createdAt: new Date(), updatedAt: new Date(), deletedAt: new Date() }
    const html = renderToStaticMarkup(<TooltipProvider><ul><SpaceSourceRow source={source} pending={false} onPreview={() => {}} onOpen={() => {}} onDelete={() => {}} onRestore={restore} /></ul></TooltipProvider>)
    expect(html).toContain('aria-label="Восстановить: Материалы.pdf"')
    expect(html).toContain("Удалён из пространства")
    expect(html).not.toContain("Открыть оригинал")
    expect(html).not.toContain("Удалить из пространства")
    expect(restore).not.toHaveBeenCalled()
  })

  it("only offers video recording when the workspace provides a working recorder", () => {
    const record = vi.fn()
    expect(renderToStaticMarkup(<SpaceHome view="all" {...callbacks} />)).not.toContain("Видеодневник")
    const html = renderToStaticMarkup(<SpaceHome view="all" {...callbacks} onRecordVideo={record} />)
    expect(html).toContain("Видеодневник")
    expect(html).toContain('data-gora-icon="Video"')
    expect(record).not.toHaveBeenCalled()
  })

  it("loads bounded metadata and never invents global file or conversation scopes", () => {
    const html = renderToStaticMarkup(<SpaceHome view="all" {...callbacks} />)
    expect(mocks.overview).toHaveBeenCalledWith({ spaceId: undefined, view: "all", query: "", offset: 0, limit: 24 })
    expect(html).toContain("Все страницы")
    expect(html).toContain("Страниц пока нет")
    expect(html).not.toContain('value="files"')
    expect(html).not.toContain('value="chats"')
    expect(html).not.toContain(">Пригласить<")
    expect(callbacks.onCreate).not.toHaveBeenCalled()
  })

  it("shows space tabs, a named favorite action and next-page navigation without loading content", () => {
    mocks.data = { items: [page], total: 50, nextOffset: 24 }
    const html = renderToStaticMarkup(<SpaceHome spaceId="space" spaceName="Мои записи" description="Рабочие материалы" view="all" {...callbacks} />)
    expect(html).toContain("Рабочие материалы")
    // Icons carry the tabs; only the open one shows its word.
    expect(html).toContain('aria-label="Материалы"')
    expect(html).toContain('aria-label="Чаты"')
    expect(html).toContain("Разобрать идею")
    expect(html).toContain('aria-label="Убрать из избранного: Разобрать идею"')
    expect(html).toContain('aria-label="Следующая страница"')
    expect(html).toContain("1–24 из 50")
    expect(mocks.spaces).toHaveBeenCalledWith(undefined, { enabled: false })
    expect(callbacks.onOpen).not.toHaveBeenCalled()
  })

  it("keeps failures and loading distinct from a successful empty library", () => {
    mocks.error = new Error("offline")
    let html = renderToStaticMarkup(<SpaceHome view="favorites" {...callbacks} />)
    expect(html).toContain("Не удалось загрузить страницы")
    expect(html).not.toContain("Избранных страниц пока нет")
    mocks.error = null; mocks.loading = true
    html = renderToStaticMarkup(<SpaceHome view="recent" {...callbacks} />)
    expect(html).toContain('role="status"')
    expect(html).not.toContain("Вы ещё не открывали страницы")
  })

  it("does not describe reference links or binary files as AI-readable text", () => {
    expect(sourceStatus({ kind: "link", extractionStatus: "reference" })).toContain("без загрузки содержимого")
    expect(sourceStatus({ kind: "file", extractionStatus: "unsupported" })).toContain("текст не извлечён")
    expect(sourceStatus({ kind: "file", extractionStatus: "error" })).toBe("Не удалось извлечь текст")
    expect(sourceStatus({ kind: "file", extractionStatus: "text" })).toBe("Текст доступен ИИ")
  })

  it("declines the page count", () => {
    expect([1, 2, 5, 11, 21, 24].map((n) => `${n} ${pagesWord(n)}`)).toEqual(["1 страница", "2 страницы", "5 страниц", "11 страниц", "21 страница", "24 страницы"])
  })
})
