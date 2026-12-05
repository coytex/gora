import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import {
  findCollectionItem,
  requestCollectionSelection,
  SettingsCollectionFrame,
  CollectionDetail,
  CollectionEmpty,
  CollectionGroup,
  CollectionItem,
  collectionRuntimeAccess,
  hydrateCollectionDraft,
  collectionShouldRemainMounted,
  focusCollectionSection,
  isCollectionSelectionReady,
} from "../../../../features/settings/settings-collection"

vi.mock("../../../../lib/trpc", () => ({
  trpc: new Proxy({}, { get() { throw new Error("A blocked settings pane attempted a runtime query") } }),
}))
vi.mock("../../../../lib/atoms", async () => {
  const { atom } = await import("jotai")
  return { agentsSettingsDialogActiveTabAtom: atom("preferences") }
})
vi.mock("../../../../features/agents/atoms", async () => {
  const { atom } = await import("jotai")
  return { selectedAgentChatIdAtom: atom(null) }
})


// These catch cross-scope deep links, silent draft loss and unavailable runtime probes.
describe("settings collection context", () => {
  const items = [
    { id: "claude-code:Global:search", name: "search", provider: "claude-code", scope: "global", projectId: undefined },
    { id: "codex:Global:search", name: "search", provider: "codex", scope: "global", projectId: undefined },
    { id: "claude-code:repo-a:search", name: "search", provider: "claude-code", scope: "project", projectId: "repo-a" },
  ]

  it("resolves equal names against provider and project scope", () => {
    expect(findCollectionItem(items, { itemId: "search", provider: "codex", scope: "global" })?.id).toBe("codex:Global:search")
    expect(findCollectionItem(items, { itemId: "search", provider: "claude-code", scope: "project", projectId: "repo-a" })?.id).toBe("claude-code:repo-a:search")
    expect(findCollectionItem(items, { itemId: "search", provider: "codex", scope: "project", projectId: "repo-a" })).toBeUndefined()
  })

  it("does not guess when a name has multiple scopes", () => {
    expect(findCollectionItem(items, { itemId: "search" })).toBeUndefined()
    expect(findCollectionItem(items, { itemId: "codex:Global:search" })?.provider).toBe("codex")
  })

  it("keeps the active draft after cancelling an internal selection", () => {
    const confirm = vi.fn(() => false)
    expect(requestCollectionSelection("first", "second", true, confirm)).toBe("first")
    expect(confirm).toHaveBeenCalledOnce()
    expect(requestCollectionSelection("first", "first", true, confirm)).toBe("first")
    expect(confirm).toHaveBeenCalledOnce()
    expect(requestCollectionSelection("first", "second", false, confirm)).toBe("second")
    expect(requestCollectionSelection("first", "second", true, () => true)).toBe("second")
  })

  it("leaves the project picker visible until an explicit worktree project is selected", () => {
    const html = renderToStaticMarkup(<SettingsCollectionFrame selected={false} list={<button>Project A</button>} onBack={() => undefined}><p>Choose a project</p></SettingsCollectionFrame>)
    expect(html).toContain('data-collection-view="list"')
    expect(html).toContain("Project A")
    const detail = renderToStaticMarkup(<SettingsCollectionFrame selected list={<button>Project A</button>} onBack={() => undefined}><p>Worktree setup</p></SettingsCollectionFrame>)
    expect(detail).toContain('data-collection-view="detail"')
    expect(detail).toContain('aria-label="Назад к списку"')
    expect(detail).toContain("Worktree setup")
  })

  it("renders list rows, empty states and the detail header on the shared collection markup", () => {
    const list = renderToStaticMarkup(<CollectionGroup title="Проект"><CollectionItem id="repo-a" selected title="repo-a" subtitle="owner/repo-a" trailing="ВМ" /><CollectionItem id="builtin" interactive={false} title="decisions" /></CollectionGroup>)
    expect(list).toContain('data-item-id="repo-a"')
    expect(list).toContain('aria-pressed="true"')
    expect(list).toContain('data-selected="true"')
    expect(list.match(/<button/g)).toHaveLength(1)
    const empty = renderToStaticMarkup(<CollectionEmpty title="Нет проектов" description="Добавьте папку"><button>Добавить</button></CollectionEmpty>)
    expect(empty).toContain('role="status"')
    expect(empty).toContain("settings-collection-empty-actions")
    const detail = renderToStaticMarkup(<CollectionDetail title="repo-a" badge="Навык" description="Пользователь" dirty actions={<button>Сохранить</button>}><p>body</p></CollectionDetail>)
    expect(detail).toContain('data-settings-dirty="true"')
    expect(detail).toContain("<h2>repo-a<span class=\"settings-collection-badge\">Навык</span></h2>")
    expect(detail).toContain("settings-collection-detail-actions")
  })

  it("keeps a changed draft when a background refresh returns older server data", () => {
    expect(hydrateCollectionDraft("my unsaved command", "saved command", "older server command")).toBe("my unsaved command")
    expect(hydrateCollectionDraft("saved command", "saved command", "new server command")).toBe("new server command")
  })

  it("refuses local-only memory probes in a server or fenced profile", () => {
    expect(collectionRuntimeAccess(null, true)).toBe("loading")
    expect(collectionRuntimeAccess({ kind: "local", status: "local" }, true)).toBe("ready")
    expect(collectionRuntimeAccess({ kind: "local", status: "local", fence: { transferId: "move" } }, false)).toBe("fenced")
    expect(collectionRuntimeAccess({ kind: "server", status: "offline" }, false)).toBe("offline")
    expect(collectionRuntimeAccess({ kind: "server", status: "connected" }, false)).toBe("ready")
    expect(collectionRuntimeAccess({ kind: "server", status: "connected", fence: { transferId: "past-transfer" } }, false)).toBe("ready")
    expect(collectionRuntimeAccess({ kind: "server", status: "connected", fence: { transferId: "past-transfer" } }, true)).toBe("server")
    expect(collectionRuntimeAccess({ kind: "server", status: "connected" }, true)).toBe("server")
  })
  it("retains an opened form through temporary connection loss", () => {
    expect(collectionShouldRemainMounted(false, "offline")).toBe(false)
    expect(collectionShouldRemainMounted(false, "ready")).toBe(true)
    expect(collectionShouldRemainMounted(true, "offline")).toBe(true)
    expect(collectionShouldRemainMounted(true, "loading")).toBe(true)
  })

  it("focuses a requested worktree section after its delayed project detail becomes available", () => {
    const scrollIntoView = vi.fn()
    const focus = vi.fn()
    let loaded = false
    const root = { querySelector: (selector: string) => loaded && selector === '[data-settings-section="worktree"]' ? { scrollIntoView, focus } : null }
    expect(focusCollectionSection(root, "worktree")).toBe(false)
    loaded = true
    expect(focusCollectionSection(root, "worktree")).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" })
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(focusCollectionSection(root, 'worktree"] *')).toBe(false)
  })

  it("waits for the routed MCP provider and retries its selection after a failed load", () => {
    const selection = { itemId: "search", provider: "codex", scope: "global" }
    const ready = { data: { groups: [] }, isLoading: false, isFetching: false, isError: false }
    const pending = { data: undefined, isLoading: true, isFetching: true, isError: false }
    expect(isCollectionSelectionReady(selection, { "claude-code": ready, codex: pending })).toBe(false)
    expect(isCollectionSelectionReady(selection, { "claude-code": ready, codex: { ...pending, isLoading: false, isFetching: false, isError: true } })).toBe(false)
    expect(isCollectionSelectionReady(selection, { "claude-code": ready, codex: { ...ready, isFetching: true } })).toBe(false)
    expect(isCollectionSelectionReady(selection, { "claude-code": ready, codex: ready })).toBe(true)
    expect(isCollectionSelectionReady({ itemId: "search" }, { "claude-code": ready, codex: pending })).toBe(false)
    expect(isCollectionSelectionReady(undefined, { "claude-code": ready, codex: pending })).toBe(true)
  })

})
