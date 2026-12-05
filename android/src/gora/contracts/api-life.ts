// Procedures of the phone's API: Spaces, people, time, boards, growth, money, files, memory (area D: Сервисы и Пространства).
// Split out of api.ts (plan «Gora Mobile 2.0», stream 1): api.ts re-exports every part and composes `Procedures` and `MUTATIONS`.
import type { ContentFolder, ContentSpace, DocumentPage, MemoryItem, PageComment, PageHistory, PortableAsset, SourcePage, TrashedFolder, TrashedSpace } from './types';
import type { ContentHit, FileEntry, FileJob, FileStat, FileVersion, FolderSize, Note, TextFile, TrashEntry } from '../files';

/** A saved state of a space or folder (a `diary_history` row; the snapshot is not needed). */
type HistoryState = { id: string; entryId: string; revision: number; createdAt?: string | number | null };
type Conflict = 'error' | 'replace' | 'keepBoth' | 'skip';
type Written = { revision: string; mtimeMs: number; size: number };

export interface LifeProcedures {                                                                        // path → [input, output]
  'diary.spacesList': [Record<string, never>, ContentSpace[]];
  'diary.spacesCreate': [{ name: string }, unknown]; 'diary.spacesUpdate': [{ id: string; name: string }, unknown]; 'diary.spacesDelete': [{ id: string; moveToSpaceId: string }, unknown];
  'diary.foldersList': [{ spaceId: string }, ContentFolder[]];
  'diary.foldersCreate': [{ spaceId: string; name: string; parentId: string | null }, unknown];
  'diary.foldersUpdate': [{ id: string; spaceId: string; name: string; parentId: string | null; expectedRevision: number }, unknown];
  'diary.foldersDelete': [{ id: string; expectedRevision: number }, unknown];
  'diary.entriesList': [{ spaceId?: string; folderId?: string | null; limit: number; offset: number; search?: string; includeHidden?: boolean }, DocumentPage[]];
  'diary.entriesGet': [{ id: string }, DocumentPage | null];
  'diary.entriesCreate': [{ spaceId: string; title: string; contentMarkdown: string; folderId: string | null }, unknown];
  'diary.entriesUpdate': [{ id: string; expectedRevision: number; title?: string; contentMarkdown?: string; spaceId?: string; folderId?: string | null; isPinned?: boolean }, unknown];
  'diary.entriesDelete': [{ id: string; expectedRevision: number; soft?: boolean }, unknown];
  /** SD2 (a newer server): the soft delete of a note and its restore; an older server answers NOT_FOUND and the phone keeps the deferred delete. */
  'diary.entriesRestore': [{ id: string }, unknown];
  'diary.onThisDay': [Record<string, never>, Array<{ id: string; spaceId: string; title: string; folderId: string | null; revision: number; yearsAgo?: number; createdAt?: string | number | null }>];
  'diary.removeAttachment': [{ entryId: string; attachmentId: string }, unknown];
  'diary.organizationTrash': [Record<string, never>, { spaces: TrashedSpace[]; folders: TrashedFolder[]; retentionDays?: number }];
  'diary.spaceHistoryList': [{ spaceId: string }, HistoryState[]]; 'diary.spaceHistoryRestore': [{ id: string; historyId: string }, unknown];
  'diary.folderHistoryList': [{ folderId: string }, HistoryState[]]; 'diary.folderHistoryRestore': [{ id: string; historyId: string; expectedRevision: number }, unknown];
  // A QUERY: the files as text, pictures as asset ids.
  'diary.exportMarkdownBundle': [{ spaceId?: string; folderId?: string; entryId?: string }, { files: { path: string; content: string; assets?: { path: string; assetId: string }[] }[]; warnings: string[] }];
  'diary.historyList': [{ entryId: string }, PageHistory[]];
  'diary.historyRestore': [{ id: string; historyId: string; expectedRevision: number }, unknown];
  'diary.addAttachment': [{ entryId: string; uploadId: string }, unknown];
  'spaceLibrary.children': [{ entryId: string }, DocumentPage[]];
  'spaceLibrary.childCreate': [{ parentEntryId: string; title: string }, DocumentPage];
  'spaceLibrary.commentsList': [{ entryId: string }, PageComment[]];
  'spaceLibrary.commentAdd': [{ entryId: string; text: string }, unknown];
  'spaceLibrary.commentResolve': [{ id: string; resolved?: boolean }, unknown];
  'spaceLibrary.commentDelete': [{ id: string }, unknown]; 'spaceLibrary.commentRestore': [{ id: string }, unknown];
  'spaceLibrary.parentSet': [{ entryId: string; parentEntryId: string | null; expectedRevision: number }, unknown];
  'spaceLibrary.sourcesList': [{ spaceId: string; offset: number; limit: number }, SourcePage];
  'spaceLibrary.sourceRead': [{ id: string; from: number; to: number }, { source: { id: string }; text: string | null; hasMore: boolean; extractionStatus?: string }];
  'spaceLibrary.sourcesImport': [{ spaceId: string; uploadId: string }, unknown];
  'assets.list': [{ ownerType: 'space' | 'diary-entry'; ownerId: string }, PortableAsset[]];
  'assets.get': [{ id: string }, PortableAsset];
  'memory.list': [{ limit: number; kind?: string; offset?: number }, MemoryItem[]]; 'memory.search': [{ query: string; limit: number; kind?: string }, MemoryItem[]]; 'memory.get': [{ id: string }, MemoryItem];
  'memory.upsert': [{ id?: string; title: string; content: string; kind?: string; tags?: string[]; importance?: number; summary?: string }, unknown]; 'memory.delete': [{ id: string }, unknown];
  'memory.neighborhood': [{ nodeId: string; depth: number; limit: number }, { nodes: MemoryItem[]; edges: Array<{ id: string; fromNodeId: string; toNodeId: string; relation: string; note?: string | null }> }];
  'memory.link': [{ fromNodeId: string; toNodeId: string; relation?: string; note?: string }, unknown]; 'memory.deleteEdge': [{ id: string }, unknown];
  'people.list': [Record<string, never>, unknown[]]; 'people.get': [{ id: string }, unknown]; 'people.getDossier': [{ personId: string }, unknown]; 'people.interactionsList': [{ personId: string }, unknown[]];
  'people.followUpsDue': [Record<string, never>, unknown[]]; 'people.create': [unknown, unknown]; 'people.update': [unknown, unknown]; 'people.interactionAdd': [unknown, unknown];
  'goals.list': [Record<string, never>, unknown[]]; 'goals.create': [unknown, unknown]; 'goals.update': [unknown, unknown]; 'goals.delete': [{ id: string }, unknown];
  'habits.list': [{ activeOnly: boolean }, unknown[]]; 'habits.getGoodStatus': [{ days: number }, { today: string; habits: unknown[] }]; 'habits.dueToday': [Record<string, never>, Array<{ id: string }>];
  'habits.logsList': [{ habitId: string }, unknown[]]; 'habits.logCompletion': [{ habitId: string; date: string }, { logged: boolean }]; 'habits.undoCompletion': [{ habitId: string; date: string }, { logged: boolean }];
  'habits.create': [unknown, unknown]; 'habits.update': [unknown, unknown];
  'calendar.entriesList': [{ from: number; to: number }, unknown[]]; 'calendar.eventsCreate': [unknown, unknown]; 'calendar.eventsUpdate': [unknown, unknown]; 'calendar.eventsDelete': [{ id: string }, unknown];
  'boards.list': [Record<string, never>, unknown[]]; 'boards.columnsList': [{ boardId: string }, unknown[]]; 'boards.tasksList': [{ boardId: string }, unknown[]];
  'boards.create': [unknown, unknown]; 'boards.columnsCreate': [unknown, unknown]; 'boards.tasksCreate': [unknown, unknown]; 'boards.tasksUpdate': [unknown, unknown]; 'boards.tasksDelete': [{ id: string }, unknown]; 'boards.tasksMove': [unknown, unknown];
  'finance.accountsList': [Record<string, never>, unknown[]]; 'finance.transactionsList': [{ accountId?: string }, unknown[]];
  'finance.accountsCreate': [unknown, unknown]; 'finance.accountsUpdate': [unknown, unknown]; 'finance.transactionsCreate': [unknown, unknown]; 'finance.transactionsUpdate': [unknown, unknown]; 'finance.transactionsDelete': [{ id: string }, unknown];
  'finance.liabilities.list': [{ kind?: string; includeClosed?: boolean }, unknown[]]; 'finance.liabilities.get': [{ id: string }, unknown]; 'finance.liabilities.overview': [{ days?: number }, unknown];
  'finance.liabilities.paymentsList': [{ liabilityId: string }, unknown[]];
  'finance.liabilities.create': [unknown, unknown]; 'finance.liabilities.update': [unknown, unknown]; 'finance.liabilities.delete': [{ id: string }, { deleted: boolean }];
  'finance.liabilities.paymentCreate': [unknown, unknown]; 'finance.liabilities.paymentDelete': [{ id: string }, { deleted: boolean }];
  // «Файлы» (server file-manager; beta.38 adds everything from stat on). Paths are `<rootId>/<relative>`.
  'fileManager.roots': [Record<string, never>, Array<{ id: string; label: string }>];
  'fileManager.list': [{ path: string; sort?: 'name' | 'mtime' | 'size' | 'kind'; direction?: 'asc' | 'desc'; showHidden?: boolean; links?: boolean; offset?: number; limit?: number }, { path: string; entries: FileEntry[]; total?: number; offset?: number; hasMore?: boolean }];
  'fileManager.stat': [{ path: string }, FileStat];
  'fileManager.mkdir': [{ parent: string; name: string }, FileEntry];
  'fileManager.mkdirp': [{ parent: string; path: string }, FileEntry];
  'fileManager.rename': [{ path: string; name: string }, FileEntry];
  'fileManager.move': [{ paths: string[]; to: string; onConflict?: Conflict }, FileEntry[]];
  'fileManager.copy': [{ paths: string[]; to: string; onConflict?: Conflict }, FileEntry[]];
  'fileManager.trash': [{ paths: string[] }, TrashEntry[]];
  'fileManager.trashList': [Record<string, never>, TrashEntry[]];
  'fileManager.restore': [{ ids: string[] }, FileEntry[]];
  'fileManager.purge': [{ ids?: string[] }, { purged: number }];
  'fileManager.search': [{ query: string; path?: string; limit?: number; kind?: 'file' | 'dir'; categories?: string[]; minSize?: number; maxSize?: number; modifiedAfter?: number; modifiedBefore?: number; showHidden?: boolean }, FileEntry[]];
  'fileManager.searchContent': [{ query: string; path?: string; limit?: number; caseSensitive?: boolean; showHidden?: boolean }, { files: ContentHit[]; truncated: boolean; tool?: string }];
  'fileManager.readText': [{ path: string; maxBytes?: number }, TextFile];
  'fileManager.writeText': [{ path: string; text: string; baseRevision: string }, Written];
  'fileManager.createFile': [{ dir: string; name: string; text?: string }, FileEntry];
  'fileManager.versions': [{ path: string }, FileVersion[]];
  'fileManager.readVersion': [{ path: string; id: string }, { text: string; binary: boolean; size: number; savedAt: number }];
  'fileManager.restoreVersion': [{ path: string; id: string }, Written];
  'fileManager.chmod': [{ paths: string[]; mode: number; recursive?: boolean; filesMode?: number }, { changed: number; failed: number }];
  'fileManager.du': [{ path: string; refresh?: boolean }, FolderSize];
  'fileManager.usage': [Record<string, never>, { total: number; free: number; used: number; roots: Array<{ id: string; label: string; files: number | null; bytes: number | null }> }];
  'fileManager.star': [{ paths: string[] }, { ok: true }];
  'fileManager.unstar': [{ paths: string[] }, { ok: true }];
  'fileManager.starred': [Record<string, never>, FileEntry[]];
  'fileManager.recent': [{ limit?: number }, FileEntry[]];
  'fileManager.markRecent': [{ path: string }, unknown];
  'fileManager.readNote': [{ path: string }, Note];
  'fileManager.writeNote': [{ path: string; text: string; baseRevision: string }, Written];
  'fileManager.createNote': [{ dir: string; title?: string; text?: string }, FileEntry];
  'fileManager.uploadImage': [{ dir: string; name: string; base64: string }, FileEntry];
  'fileManager.absolutePath': [{ path: string }, { path: string }];
  'fileManager.compress': [{ paths: string[]; to?: string; name?: string }, { jobId: string }];
  'fileManager.extract': [{ path: string; to?: string }, { jobId: string }];
  'fileManager.jobs': [Record<string, never>, FileJob[]];
  'fileManager.job': [{ id: string }, FileJob];
  'fileManager.cancelJob': [{ id: string }, unknown];
  'fileManager.importUpload': [{ uploadId: string; dir: string; name: string; relativeDir?: string; onConflict?: 'keepBoth' | 'replace' | 'skip' }, FileEntry & { skipped?: boolean }];
}
/** The mutations among life procedures (queries are everything else). */
export const LIFE_MUTATIONS = [
  'diary.spacesCreate','diary.spacesUpdate','diary.spacesDelete','diary.foldersCreate',
  'diary.foldersUpdate','diary.foldersDelete','diary.entriesCreate','diary.entriesUpdate',
  'diary.entriesDelete','diary.entriesRestore','diary.removeAttachment','diary.spaceHistoryRestore','diary.folderHistoryRestore','diary.historyRestore','diary.addAttachment','spaceLibrary.parentSet',
  'spaceLibrary.sourcesImport','spaceLibrary.childCreate','spaceLibrary.commentAdd','spaceLibrary.commentResolve','spaceLibrary.commentDelete','spaceLibrary.commentRestore','memory.upsert','memory.delete','memory.link',
  'memory.deleteEdge','people.create','people.update','people.interactionAdd',
  'goals.create','goals.update','goals.delete','habits.logCompletion',
  'habits.undoCompletion','habits.create','habits.update','calendar.eventsCreate',
  'calendar.eventsUpdate','calendar.eventsDelete','boards.create','boards.columnsCreate',
  'boards.tasksCreate','boards.tasksUpdate','boards.tasksDelete','boards.tasksMove',
  'finance.accountsCreate','finance.accountsUpdate','finance.transactionsCreate','finance.transactionsUpdate',
  'finance.transactionsDelete','finance.liabilities.create','finance.liabilities.update','finance.liabilities.delete',
  'finance.liabilities.paymentCreate','finance.liabilities.paymentDelete','fileManager.mkdir','fileManager.mkdirp',
  'fileManager.rename','fileManager.move','fileManager.copy','fileManager.trash',
  'fileManager.restore','fileManager.purge','fileManager.writeText','fileManager.createFile',
  'fileManager.restoreVersion','fileManager.chmod','fileManager.star','fileManager.unstar',
  'fileManager.markRecent','fileManager.writeNote','fileManager.createNote','fileManager.uploadImage',
  'fileManager.importUpload','fileManager.compress','fileManager.extract','fileManager.cancelJob',
] as const satisfies ReadonlyArray<keyof LifeProcedures>;
