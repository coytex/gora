import { atom } from "jotai"
import { profileStorage } from "../../lib/profile-storage"

export type DocumentLocation = {
  spaceId: string
  folderId: string | null
  entryId: string | null
  view?: "editor" | "all" | "favorites" | "recent"
}

export function documentLocationView(location: DocumentLocation): NonNullable<DocumentLocation["view"]> {
  return location.view ?? (location.entryId || location.folderId ? "editor" : "all")
}

// Persisted per runtime profile (server-runtime S10): the open page of a server
// profile must not reopen in the local profile. Legacy keys migrate once.
export function readDocumentLocation(storage: Pick<Storage, "getItem"> = profileStorage): DocumentLocation {
  const entryId = storage.getItem("diary:active") || null
  const view = storage.getItem("diary:view")
  const resolvedView = (["editor", "all", "favorites", "recent"].includes(view ?? "") ? view : entryId ? "editor" : "all") as NonNullable<DocumentLocation["view"]>
  return {
    spaceId: storage.getItem("diary:space") ?? "diary-default",
    folderId: resolvedView === "editor" ? storage.getItem("diary:folder") || null : null,
    entryId: resolvedView === "editor" ? entryId : null,
    view: resolvedView,
  }
}
export const documentLocationAtom = atom<DocumentLocation>(readDocumentLocation())
export const documentNavigationRequestAtom = atom<DocumentLocation | null>(null)
export const documentExplorerOpenAtom = atom(true)

export function sameDocumentLocation(a: DocumentLocation, b: DocumentLocation) {
  return a.spaceId === b.spaceId && a.folderId === b.folderId && a.entryId === b.entryId && documentLocationView(a) === documentLocationView(b)
}
