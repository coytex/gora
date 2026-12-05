import { describe, expect, it } from "vitest"
import { hubModeItems, resolveHubModeSelection } from "./hub-mode-selection"

const modeIds = ["hub-default", "arsen", "coach"]

describe("resolveHubModeSelection", () => {
  it("the server's active mode wins over a stale local id", () => {
    expect(resolveHubModeSelection({ modeIds, serverActiveId: "arsen", localId: "coach" })).toBe("arsen")
    expect(resolveHubModeSelection({ modeIds, serverActiveId: "hub-default", localId: "arsen" })).toBe("hub-default")
  })

  it("before the server answers, a known local id is shown, an unknown one is not", () => {
    expect(resolveHubModeSelection({ modeIds, serverActiveId: undefined, localId: "arsen" })).toBe("arsen")
    expect(resolveHubModeSelection({ modeIds, serverActiveId: undefined, localId: "deleted" })).toBeNull()
    expect(resolveHubModeSelection({ modeIds, serverActiveId: undefined })).toBeNull()
  })

  it("a choice being saved is shown until the server confirms it", () => {
    expect(resolveHubModeSelection({ modeIds, serverActiveId: "hub-default", pendingId: "arsen" })).toBe("arsen")
    // A just created mode is not in the list yet.
    expect(resolveHubModeSelection({ modeIds, serverActiveId: "hub-default", pendingId: "new-mode" })).toBe("new-mode")
  })

  it("a server without an active mode falls back to the first (default) mode", () => {
    expect(resolveHubModeSelection({ modeIds, serverActiveId: null, localId: "arsen" })).toBe("hub-default")
  })
})

describe("hubModeItems", () => {
  const list = [{ id: "hub-default", name: "Основной", systemPrompt: "" }, { id: "arsen", name: "Arsen Markaryan", systemPrompt: null }]
  it("adds the server's active mode when the cached list does not have it yet", () => {
    const items = hubModeItems(list, { id: "new-mode", name: "Новая", systemPrompt: "Будь кратким" })
    expect(items.map((m) => m.name)).toEqual(["Основной", "Arsen Markaryan", "Новая"])
    expect(items[1].systemPrompt).toBe("")
  })

  it("keeps the list as is when it already has the active mode, or nothing is known", () => {
    expect(hubModeItems(list, { id: "arsen", name: "Arsen Markaryan" })).toHaveLength(2)
    expect(hubModeItems(list, null)).toHaveLength(2)
    expect(hubModeItems(undefined, undefined)).toEqual([])
  })
})
