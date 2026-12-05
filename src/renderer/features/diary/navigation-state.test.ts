import { beforeAll, describe, expect, it, vi } from "vitest"
vi.stubGlobal("localStorage", { getItem: () => null })
let navigation: typeof import("./navigation-state")
beforeAll(async () => { navigation = await import("./navigation-state") })
const storage = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null })
describe("personal space navigation", () => {
  it("keeps a legacy open page in the editor on upgrade", () => {
    expect(navigation.readDocumentLocation(storage({ "diary:active": "page", "diary:space": "music" })))
      .toMatchObject({ entryId: "page", spaceId: "music", view: "editor" })
  })
  it("restores the overview and treats favorites and recents as separate history locations", () => {
    const location = navigation.readDocumentLocation(storage({ "diary:view": "favorites", "diary:space": "music" }))
    expect(location).toMatchObject({ entryId: null, view: "favorites" })
    expect(navigation.sameDocumentLocation(location, { ...location, view: "recent" })).toBe(false)
  })
  it("ignores an invalid stored view without losing the open page", () => {
    expect(navigation.readDocumentLocation(storage({ "diary:active": "page", "diary:view": "bad" })).view).toBe("editor")
    expect(navigation.readDocumentLocation(storage({})).view).toBe("all")
  })
  it("does not create overview pages in the last editor folder after reopening", () => {
    expect(navigation.readDocumentLocation(storage({ "diary:active": "old-page", "diary:folder": "old-folder", "diary:view": "all" })))
      .toMatchObject({ entryId: null, folderId: null, view: "all" })
  })
})
