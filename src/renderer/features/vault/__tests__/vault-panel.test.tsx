import { describe, expect, it } from "vitest"
import type { ReactElement } from "react"
import { renderToStaticMarkup as renderMarkup } from "react-dom/server"
import { TooltipProvider } from "../../../components/ui/tooltip"
import { VaultPanel } from "../vault-panel"
import { visibleVaultNodes, vaultBreadcrumbs } from "../view-model"
import type { VaultOwnerState } from "../../../../shared/vault-owner-api"
import type { CatalogNode } from "../../../../shared/vault/types"
const node = (
  id: string,
  parent: string | null,
  kind: "file" | "folder",
  trashed_at: number | null = null,
): CatalogNode => ({
  id,
  parent,
  kind,
  name: id,
  created_at: 1,
  modified_at: 1,
  trashed_at,
  trash_origin: null,
})
const state: VaultOwnerState = {
  state: "locked",
  vaultId: null,
  runtime: { serverId: "server", profileId: "profile", vaultId: null },
  needsHeadTrust: false,
  recoveryVerified: false,
  notices: [],
  head: null,
  files: [],
  quota: null,
  privateVolume: null,
  disclosures: [],
  broadControlBlocked: false,
}
const renderToStaticMarkup = (element: ReactElement) =>
  renderMarkup(<TooltipProvider>{element}</TooltipProvider>)
describe("vault owner files UI", () => {
  it("opens locked with native owner actions and no password/recovery fields", () => {
    const html = renderToStaticMarkup(<VaultPanel initialState={state} />)
    expect(html).toContain("Личное облако")
    expect(html).toContain("Создать личное облако")
    expect(html).toContain("Открыть резервную копию")
    expect(html).not.toContain('type="password"')
    expect(html).not.toContain('name="recoveryKey"')
  })
  it("shows file workflow and honest cache warning when unlocked", () => {
    const html = renderToStaticMarkup(
      <VaultPanel
        initialState={{
          ...state,
          state: "unlocked",
          vaultId: "v",
          files: [
            node("personal", null, "folder"),
            node("notes.txt", null, "file"),
          ],
          privateVolume: {
            state: "unmounted",
            safeForBroadControl: true,
            pendingRequests: 0,
            cacheNotice: "Applications may retain plaintext copies",
          },
        }}
      />,
    )
    expect(html).toContain("Добавить файлы")
    expect(html).toContain('aria-label="Новая папка"')
    expect(html).toContain("Корзина")
    expect(html).toContain("notes.txt")
    expect(html).toContain("Applications may retain plaintext copies")
  })
  it("identifies offline recovery and disables mutation controls while keeping Close available", () => {
    const html = renderToStaticMarkup(
      <VaultPanel
        api={{} as any}
        initialState={{ ...state, state: "unlocked", readOnly: true }}
      />,
    )
    expect(html).toContain("Резервная копия · только чтение")
    const buttons = [
      ...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g),
    ].map((match) => ({
      attributes: match[1],
      label: /aria-label="([^"]*)"/.exec(match[1])?.[1],
    }))
    expect(
      buttons.find((button) => button.label === "Новая папка")?.attributes,
    ).toMatch(/\sdisabled=/)
    const close = buttons.find((button) => button.label === "Закрыть копию")
    expect(close).toBeDefined()
    expect(close!.attributes).not.toMatch(/\sdisabled=/)
  })
  it("hides whole trashed subtrees from files and search results", () => {
    const nodes = [
      node("private", null, "folder", 20),
      node("nested", "private", "folder"),
      node("canary.txt", "nested", "file"),
      node("visible.txt", null, "file"),
    ]
    expect(
      visibleVaultNodes(nodes, { parent: null, trash: false, query: "" }).map(
        (n) => n.id,
      ),
    ).toEqual(["visible.txt"])
    expect(
      visibleVaultNodes(nodes, { parent: null, trash: false, query: "canary" }),
    ).toEqual([])
    expect(
      visibleVaultNodes(nodes, { parent: null, trash: true, query: "" }).map(
        (n) => n.id,
      ),
    ).toEqual(["private"])
    expect(vaultBreadcrumbs(nodes, "nested").map((n) => n.id)).toEqual([
      "private",
      "nested",
    ])
  })
  it("shows busy unlocked truth while suppressing all private file rendering", () => {
    const html = renderToStaticMarkup(
      <VaultPanel
        initialState={{
          ...state,
          state: "unlocked",
          vaultId: "v",
          privateViewBlocked: true,
          files: [node("hidden-after-purge-canary.txt", null, "file")],
          privateVolume: {
            state: "busy",
            safeForBroadControl: false,
            pendingRequests: 1,
            cacheNotice: "OS cache warning",
            message: "Close private files and retry locking",
          },
        }}
      />,
    )
    expect(html).toContain("ключи ещё в памяти")
    expect(html).toContain("Close private files and retry locking")
    expect(html).toContain("Вернуться к файлам")
    expect(html).not.toContain("hidden-after-purge-canary.txt")
  })
})
