import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ data: {} as Record<string, any> }))
vi.mock("../../lib/trpc", () => {
  const query = (name: string) => ({ useQuery: () => ({ data: f.data[name], isLoading: false, error: null, refetch: vi.fn() }) })
  const mutation = () => ({ useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, error: null }) })
  return { trpc: { useUtils: () => ({ designFigma: { tokenStatus: { invalidate: vi.fn() } } }), designFigma: { tokenStatus: query("token"), inboxOutline: query("inbox"), linkOutline: query("link"), importStart: mutation(), tokenSet: mutation(), tokenClear: mutation() } } }
})
import { FigmaSettings } from "../settings/figma-settings"
import { Pick } from "./figma-import-popover"

beforeEach(() => {
  f.data = {
    token: { configured: true, hint: "k3Q9" },
    inbox: { name: "Булочная", frames: 3, truncated: false, stamp: "20261204-101500", images: 4, renders: 3, variables: 12, libraryComponents: 2, warnings: [], fileKey: null, pages: [
      { id: "0:1", name: "Экраны", frames: [{ id: "1:1", name: "Главная", type: "FRAME", w: 390, h: 844, dev: "m390" }, { id: "1:2", name: "Сайт", type: "FRAME", w: 1200, h: 800, dev: "web1200" }] },
      { id: "0:2", name: "Пусто", frames: [] },
    ] },
  }
})

describe("Settings → Интеграции → Figma", () => {
  it("says the token is set and shows only its last four characters; the field is write-only", () => {
    const html = renderToStaticMarkup(<FigmaSettings />)
    expect(html).toContain("оканчивается на k3Q9")
    expect(html).toContain('type="password"')
    expect(html).toContain("Удалить")
    expect(html).not.toContain("figd_TEST")
  })
  it("without a token it says so, offers no removal and the save button waits for a value", () => {
    f.data.token = { configured: false, hint: null }
    const html = renderToStaticMarkup(<FigmaSettings />)
    expect(html).toContain("Токен не задан")
    expect(html).not.toContain("Удалить")
    expect(html).toMatch(/data-testid="figma-token-save"[^>]*disabled|disabled=""[^>]*data-testid="figma-token-save"/)
  })
})

describe("the picker", () => {
  it("lists pages with frames, each with its device and size, what the file holds, and the two options; empty pages are not shown", () => {
    const html = renderToStaticMarkup(<Pick projectId="p1" source={{ kind: "inbox", stamp: "20261204-101500" }} onBack={() => undefined} onStarted={() => undefined} />)
    expect(html).toContain("Булочная")
    expect(html).toContain("Кадров 3, картинок 4, переменных 12")
    expect(html).toContain("Компонентов из библиотек: 2")
    for (const s of ["Экраны", "Главная", "m390", "390×844", "web1200", "1200×800", "Скачать шрифты Google", "Сверить с Figma"]) expect(html).toContain(s)
    expect(html).not.toContain("Пусто")
  })
})
