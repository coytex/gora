import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"

const h = vi.hoisted(() => ({
  listing: {} as Record<string, unknown>,
  invalidated: [] as string[],
}))
vi.mock("../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      projects: { listServerDirectories: { invalidate: async () => { h.invalidated.push("dirs") }, prefetch: vi.fn(async () => {}) } },
      fileManager: { list: { invalidate: async () => { h.invalidated.push("files") } } },
    }),
    projects: { listServerDirectories: { useQuery: () => h.listing } },
    fileManager: { mkdir: { useMutation: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }) } },
  },
}))
vi.mock("../lib/runtime-target", () => ({ useRuntimeTarget: () => ({ target: { kind: "server", status: "connected" }, profileKey: "s/p" }) }))

import { TooltipProvider } from "./ui/tooltip"
import { directoryErrorMessage, ServerDirectoryBrowser } from "./server-project-directory-dialog"

const query = (over: Record<string, unknown>) => ({ data: undefined, error: null, isFetching: false, isPlaceholderData: false, refetch: vi.fn(), ...over })
const data = {
  currentPath: "/srv/gora/files/workspaces", currentLabel: "Проекты", parentPath: null, canSelect: false, fileManagerPath: "workspaces",
  items: [{ name: "alpha", path: "/srv/gora/files/workspaces/alpha", description: "" }, { name: "beta", path: "/srv/gora/files/workspaces/beta", description: "" }],
}
const render = () => renderToStaticMarkup(<TooltipProvider><ServerDirectoryBrowser connected onChoose={() => {}} /></TooltipProvider>)
beforeEach(() => { h.invalidated.length = 0 })

describe("server folder browser states", () => {
  it("first load shows skeleton rows, not the bare loading text", () => {
    h.listing = query({ isFetching: true })
    const html = render()
    expect(html).toContain('data-skeleton-list="folder"')
    expect(html).not.toMatch(/<p[^>]*role="status"[^>]*>Загружаю папки/)
    expect(html).not.toContain("alpha")
  })

  it("a cached list is shown immediately while it refreshes in the background (no skeleton, no loading text)", () => {
    h.listing = query({ data, isFetching: true })
    const html = render()
    expect(html).toContain("alpha")
    expect(html).toContain("beta")
    expect(html).not.toContain("data-skeleton-list")
    expect(html).toContain('aria-busy="true"')
  })

  it("the previous folder stays visible but inert while the next one loads", () => {
    h.listing = query({ data, isFetching: true, isPlaceholderData: true })
    const html = render()
    expect(html).toContain("alpha")
    expect(html).toContain("pointer-events-none")
  })

  it("a timeout shows a clear error with a «Повторить» action instead of spinning", () => {
    h.listing = query({ error: { message: "The server did not answer projects.listServerDirectories within 45 s", data: { code: "TIMEOUT" } } })
    const html = render()
    expect(html).toContain('role="alert"')
    expect(html).toContain("Не удалось загрузить папки")
    expect(html).toContain("Сервер не ответил вовремя")
    expect(html).toContain("Повторить")
    expect(html).not.toContain("data-skeleton-list")
  })

  it("keeps showing the cached list under the error when only the refresh failed", () => {
    h.listing = query({ data, error: { message: "offline", data: null } })
    const html = render()
    expect(html).toContain("alpha")
    expect(html).toContain("Повторить")
  })

  it("other errors show their own message", () => {
    expect(directoryErrorMessage({ message: "FORBIDDEN path", data: { code: "FORBIDDEN" } }, (k) => k)).toBe("FORBIDDEN path")
    expect(directoryErrorMessage({ message: "x", data: { code: "TIMEOUT" } }, (k) => k)).toBe("core.serverDirectory.timedOut")
  })
})
