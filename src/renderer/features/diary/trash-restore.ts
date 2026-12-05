/**
 * Restore helpers shared by the trash dialog and the «Отменить» action of the
 * delete-with-undo toasts. Deletions are soft (trash); each one records a
 * history snapshot, and restoring re-applies the newest snapshot.
 */
import { translate } from "../../lib/i18n"
import { trpcClient } from "../../lib/trpc"

export async function restoreEntryFromTrash(id: string, revision?: number) {
  const versions = await trpcClient.diary.historyList.query({ entryId: id })
  const previous = versions.at(-1)
  if (!previous) throw new Error(translate("notesEditor.trash.versionNotFound"))
  const expectedRevision = revision ?? (await trpcClient.diary.entriesGet.query({ id }))?.revision
  if (expectedRevision === undefined) throw new Error(translate("notesEditor.trash.noteNotFound"))
  return trpcClient.diary.historyRestore.mutate({ id, historyId: previous.id, expectedRevision })
}

export async function restoreFolderFromTrash(id: string, revision?: number) {
  const versions = await trpcClient.diary.folderHistoryList.query({ folderId: id })
  const version = versions.at(-1)
  if (!version) throw new Error(translate("notesEditor.trash.versionNotFound"))
  const expectedRevision = revision ?? (await trpcClient.diary.organizationTrash.query()).folders.find(folder => folder.id === id)?.revision
  if (expectedRevision === undefined) throw new Error(translate("notesEditor.trash.folderNotFound"))
  return trpcClient.diary.folderHistoryRestore.mutate({ id, historyId: version.id, expectedRevision })
}

export async function restoreSpaceFromTrash(id: string) {
  const versions = await trpcClient.diary.spaceHistoryList.query({ spaceId: id })
  const version = versions.at(-1)
  if (!version) throw new Error(translate("notesEditor.trash.versionNotFound"))
  return trpcClient.diary.spaceHistoryRestore.mutate({ id, historyId: version.id })
}
