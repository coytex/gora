import { tm } from "../i18n"
import { revisionConflict } from "./revision-conflict"
import { and, desc, eq, isNull, isNotNull, count, sql, type SQL } from "drizzle-orm"
import { getRuntime, isCapabilityError } from "../../runtime"
import { basename, extname, join, relative, isAbsolute, sep } from "node:path"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { getDatabase, unicodeLikeSql } from "../db"
import { isInsideRootSync } from "../assets/confine"
import { assetUrl, getAssetStore, SPACE_SOURCE_KIND, type AssetRecord } from "../assets/service"
import { SPACE_SOURCE_OWNER } from "../assets/ids"
import { contentSpaces, diaryEntries, spaceEntryMetadata, spaceComments, spaceSources } from "../db/schema"
import { createId } from "../db/utils"
import { createDiaryEntry, getDiaryEntry } from "./diary"
import { diaryDraftScope } from "./diary-workspace"
import { broadcastLifeChanged } from "./broadcast"

function requireSpace(id: string) {
  const row = getDatabase().select().from(contentSpaces).where(eq(contentSpaces.id, id)).get()
  if (!row || row.deletedAt) throw new Error("Space not found")
  return row
}
function requirePage(id: string, revision?: number) {
  const row = getDiaryEntry(id)
  if (!row || row.deletedAt) throw new Error("Page not found")
  requireSpace(row.spaceId)
  if (revision !== undefined && revision !== row.revision) throw revisionConflict()
  return row
}
function changed() { broadcastLifeChanged("diary", "library_update") }
const metadataFields = { id: diaryEntries.id, title: diaryEntries.title, spaceId: diaryEntries.spaceId,
  folderId: diaryEntries.folderId, revision: diaryEntries.revision, isFavorite: diaryEntries.isFavorite,
  isPinned: diaryEntries.isPinned, updatedAt: diaryEntries.updatedAt,
  parentEntryId: spaceEntryMetadata.parentEntryId, lastOpenedAt: spaceEntryMetadata.lastOpenedAt }
function pagination(offset = 0, limit = 50) { return { offset: Math.max(0, Math.floor(offset)), limit: Math.max(1, Math.min(100, Math.floor(limit))) } }
export function libraryOverview(input: { spaceId?: string; view?: "all" | "favorites" | "recent"; query?: string; offset?: number; limit?: number } = {}) {
  const db = getDatabase(), page = pagination(input.offset, input.limit)
  if (input.spaceId) requireSpace(input.spaceId)
  const conditions: SQL[] = [isNull(diaryEntries.deletedAt), isNull(contentSpaces.deletedAt)]
  if (input.spaceId) conditions.push(eq(diaryEntries.spaceId, input.spaceId))
  if (input.view === "favorites") conditions.push(eq(diaryEntries.isFavorite, 1))
  if (input.view === "recent") conditions.push(sql`${spaceEntryMetadata.lastOpenedAt} IS NOT NULL`)
  if (input.query?.trim()) conditions.push(unicodeLikeSql(diaryEntries.title, "%" + input.query.trim() + "%"))
  const where = and(...conditions)
  const total = db.select({ total: count() }).from(diaryEntries).innerJoin(contentSpaces, eq(contentSpaces.id, diaryEntries.spaceId))
    .leftJoin(spaceEntryMetadata, eq(spaceEntryMetadata.entryId, diaryEntries.id)).where(where).get()!.total
  const items = db.select(metadataFields).from(diaryEntries).innerJoin(contentSpaces, eq(contentSpaces.id, diaryEntries.spaceId))
    .leftJoin(spaceEntryMetadata, eq(spaceEntryMetadata.entryId, diaryEntries.id)).where(where)
    .orderBy(input.view === "recent" ? desc(spaceEntryMetadata.lastOpenedAt) : desc(diaryEntries.updatedAt), desc(diaryEntries.id))
    .offset(page.offset).limit(page.limit).all()
  for (const item of items) {
    if (!item.parentEntryId) continue
    const parent = db.select({ spaceId: diaryEntries.spaceId, deletedAt: diaryEntries.deletedAt }).from(diaryEntries).where(eq(diaryEntries.id,item.parentEntryId)).get()
    if (!parent || parent.deletedAt || parent.spaceId !== item.spaceId) item.parentEntryId = null
  }
  return { items, total, nextOffset: page.offset + items.length < total ? page.offset + items.length : null }
}
export function visitEntry(entryId: string) {
  requirePage(entryId)
  const db = getDatabase(), existing = db.select().from(spaceEntryMetadata).where(eq(spaceEntryMetadata.entryId, entryId)).get()
  // Keep ordering deterministic even when two opens share the same clock millisecond.
  const latest = db.select({ time: sql<number>`coalesce(max(${spaceEntryMetadata.lastOpenedAt}), 0)` }).from(spaceEntryMetadata).get()!.time
  const lastOpenedAt = new Date(Math.max(Date.now(), latest + 1))
  db.insert(spaceEntryMetadata).values({ entryId, parentEntryId: existing?.parentEntryId ?? null, lastOpenedAt, updatedAt: lastOpenedAt })
    .onConflictDoUpdate({ target: spaceEntryMetadata.entryId, set: { lastOpenedAt, updatedAt: lastOpenedAt } }).run()
  return { entryId, lastOpenedAt }
}
export function setPageParent(input: { entryId: string; parentEntryId: string | null; expectedRevision?: number }) {
  const db = getDatabase()
  return db.transaction(() => {
    const page = requirePage(input.entryId, input.expectedRevision)
    if (input.parentEntryId) {
      const parent = requirePage(input.parentEntryId)
      if (parent.spaceId !== page.spaceId) throw new Error("PAGE_SPACE_MISMATCH")
      const seen = new Set([input.entryId]); let current: string | null = parent.id
      while (current) {
        if (seen.has(current)) throw new Error("PAGE_CYCLE")
        seen.add(current)
        const ancestor = requirePage(current)
        if (ancestor.spaceId !== page.spaceId) throw new Error("PAGE_SPACE_MISMATCH")
        current = db.select().from(spaceEntryMetadata).where(eq(spaceEntryMetadata.entryId, current)).get()?.parentEntryId ?? null
      }
    }
    db.insert(spaceEntryMetadata).values({ entryId: page.id, parentEntryId: input.parentEntryId, updatedAt: new Date() })
      .onConflictDoUpdate({ target: spaceEntryMetadata.entryId, set: { parentEntryId: input.parentEntryId, updatedAt: new Date() } }).run()
    changed()
    return { entryId: page.id, parentEntryId: input.parentEntryId }
  })
}
export function listChildPages(entryId: string) {
  const page = requirePage(entryId), db = getDatabase()
  return db.select(metadataFields).from(diaryEntries).innerJoin(spaceEntryMetadata, eq(spaceEntryMetadata.entryId, diaryEntries.id))
    .where(and(eq(spaceEntryMetadata.parentEntryId, entryId), eq(diaryEntries.spaceId, page.spaceId), isNull(diaryEntries.deletedAt)))
    .orderBy(desc(diaryEntries.updatedAt)).all()
}
export function createChildPage(input: { parentEntryId: string; title: string; contentMarkdown?: string; expectedRevision?: number }) {
  return getDatabase().transaction(() => {
    const parent = requirePage(input.parentEntryId, input.expectedRevision)
    const entry = createDiaryEntry({ title: input.title, contentMarkdown: input.contentMarkdown ?? "", spaceId: parent.spaceId, folderId: parent.folderId })
    setPageParent({ entryId: entry.id, parentEntryId: parent.id })
    return { ...entry, parentEntryId: parent.id }
  })
}
function commentOutput(row: typeof spaceComments.$inferSelect) {
  const { fromOffset, toOffset, ...rest } = row
  return { ...rest, from: fromOffset, to: toOffset }
}
export function listPageComments(entryId: string, includeDeleted = false) {
  requirePage(entryId)
  return getDatabase().select().from(spaceComments).where(and(eq(spaceComments.entryId, entryId), includeDeleted ? undefined : isNull(spaceComments.deletedAt)))
    .orderBy(spaceComments.createdAt).all().map(commentOutput)
}
export function addPageComment(input: { entryId: string; body: string; revision: number; quote?: string; from?: number; to?: number }) {
  const db = getDatabase()
  return db.transaction(() => {
    const page = requirePage(input.entryId, input.revision), body = input.body.trim()
    if (!body || body.length > 20000) throw new Error("Comment body is required and limited to 20000 characters")
    const markdown = page.contentMarkdown ?? page.content
    if ((input.from === undefined) !== (input.to === undefined)) throw new Error("Invalid comment anchor")
    if (input.from !== undefined && input.to !== undefined && (!Number.isInteger(input.from) || !Number.isInteger(input.to) || input.from < 0 || input.to < input.from || input.to > markdown.length || (input.quote !== undefined && markdown.slice(input.from, input.to) !== input.quote))) throw new Error("Invalid comment anchor")
    const now = new Date()
    const row = db.insert(spaceComments).values({ entryId: page.id, body, revision: page.revision, quote: input.quote ?? null,
      fromOffset: input.from ?? null, toOffset: input.to ?? null, createdAt: now, updatedAt: now }).returning().get()!
    changed(); return commentOutput(row)
  })
}
function requireComment(id: string) {
  const row = getDatabase().select().from(spaceComments).where(eq(spaceComments.id, id)).get()
  if (!row || row.deletedAt) throw new Error("Comment not found")
  requirePage(row.entryId); return row
}
export function resolvePageComment(input: { id: string; resolved: boolean }) {
  requireComment(input.id)
  const row = getDatabase().update(spaceComments).set({ resolved: input.resolved, updatedAt: new Date() }).where(eq(spaceComments.id, input.id)).returning().get()!
  changed(); return commentOutput(row)
}
export function deletePageComment(id: string) {
  requireComment(id)
  getDatabase().update(spaceComments).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(spaceComments.id, id)).run()
  changed(); return { success: true as const }
}
const textExtensions = new Set([".txt", ".md", ".markdown", ".csv", ".json", ".jsonl", ".yaml", ".yml", ".xml", ".html", ".css", ".js", ".jsx", ".ts", ".tsx", ".py", ".rs", ".go", ".java", ".c", ".cpp", ".h", ".sh", ".sql", ".toml", ".ini", ".log", ".code"])
function sourceRoot() { return join(getRuntime().host.paths.userData, "space-sources", diaryDraftScope()) }
function sourceOutput(row: typeof spaceSources.$inferSelect) {
  const { localPath, contentText, ...metadata } = row
  return metadata
}
function requireSource(id: string) {
  const row = getDatabase().select().from(spaceSources).where(eq(spaceSources.id, id)).get()
  if (!row || row.deletedAt) throw new Error("Source not found")
  requireSpace(row.spaceId); return row
}
/** `assets.owner_type` of a space source (`owner_id` = space id); shared with the desktop upload half. */
export { SPACE_SOURCE_OWNER }
/**
 * Import a file source as a portable asset (S15): either a local `path` (the
 * desktop picker, local mode) or an `uploadId` committed through
 * `POST /uploads/:id/commit` for this space (server half of the split). Text
 * is extracted from the stored copy; the row keeps `assetId` plus the stored
 * path so legacy readers keep working. Re-importing the same uploadId returns
 * the existing source instead of a duplicate.
 */
export function importSpaceSource(input: { spaceId: string; path?: string; uploadId?: string }) {
  requireSpace(input.spaceId)
  const store = getAssetStore()
  let record: AssetRecord
  if (input.uploadId) {
    const existing = getDatabase().select().from(spaceSources)
      .where(and(eq(spaceSources.assetId, input.uploadId), eq(spaceSources.spaceId, input.spaceId))).get()
    if (existing) return sourceOutput(existing)
    const uploaded = store.get(input.uploadId)
    if (!uploaded || uploaded.deletedAt !== null) throw new Error("Uploaded source not found")
    if (uploaded.kind !== SPACE_SOURCE_KIND || uploaded.ownerType !== SPACE_SOURCE_OWNER || uploaded.ownerId !== input.spaceId) throw new Error("Uploaded source does not belong to this space")
    record = uploaded
  } else {
    if (!input.path) throw new Error("A file path or an uploadId is required")
    const path = realpathSync(input.path), stat = statSync(path)
    if (!stat.isFile() || stat.size > 100 * 1024 * 1024) throw new Error("Source must be a file no larger than 100 MiB")
    record = store.createFromFileSync({ kind: SPACE_SOURCE_KIND, ownerType: SPACE_SOURCE_OWNER, ownerId: input.spaceId, sourcePath: path, name: basename(path) })
  }
  const file = store.resolveFile(record.id)
  if (!file) throw new Error("Source file is unavailable")
  const ext = extname(record.name).toLowerCase()
  let contentText: string | null = null, extractionStatus = "unsupported"
  if (textExtensions.has(ext) && record.size <= 2 * 1024 * 1024) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file.path))
      if (!text.includes("\0")) { contentText = text; extractionStatus = "text" }
    } catch { extractionStatus = "error" }
  }
  try {
    const now = new Date()
    const row = getDatabase().insert(spaceSources).values({ spaceId: input.spaceId, name: record.name, kind: "file",
      mimeType: extractionStatus === "text" ? "text/plain" : record.mime, size: record.size,
      localPath: file.path, assetId: record.id, contentText, extractionStatus, createdAt: now, updatedAt: now }).returning().get()!
    changed(); return sourceOutput(row)
  } catch (error) { if (!input.uploadId) store.remove(record.id); throw error }
}
export async function pickSpaceSources(spaceId: string) {
  requireSpace(spaceId)
  const scope = diaryDraftScope()
  const picked = await getRuntime().native.pickFiles({ multiple: true, title: tm("srvLife.library.addSourcesTitle") })
  if (diaryDraftScope() !== scope) throw new Error("PROFILE_CHANGED: data profile changed while choosing sources; reopen the picker")
  requireSpace(spaceId)
  const items: ReturnType<typeof importSpaceSource>[] = [], errors: { name: string; message: string }[] = []
  if (picked) for (const path of picked) {
    try { items.push(importSpaceSource({ spaceId, path })) }
    catch (error) { errors.push({ name: basename(path), message: error instanceof Error ? error.message : String(error) }) }
  }
  return { canceled: picked === null, items, errors }
}
export function addSpaceSourceLink(input: { spaceId: string; name: string; url: string }) {
  requireSpace(input.spaceId)
  const url = new URL(input.url)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Only HTTP(S) references without credentials are supported")
  const name = input.name.trim(); if (!name) throw new Error("Source name is required")
  const now = new Date()
  const row = getDatabase().insert(spaceSources).values({ spaceId: input.spaceId, name, kind: "link", url: url.href,
    extractionStatus: "reference", createdAt: now, updatedAt: now }).returning().get()!
  changed(); return sourceOutput(row)
}
export function listSpaceSources(input: { spaceId: string; offset?: number; limit?: number; includeDeleted?: boolean; deletedOnly?: boolean }) {
  requireSpace(input.spaceId)
  const db = getDatabase(), page = pagination(input.offset, input.limit)
  const where = and(eq(spaceSources.spaceId, input.spaceId), input.deletedOnly ? isNotNull(spaceSources.deletedAt) : input.includeDeleted ? undefined : isNull(spaceSources.deletedAt))
  const total = db.select({ total: count() }).from(spaceSources).where(where).get()!.total
  const items = db.select({ id: spaceSources.id, spaceId: spaceSources.spaceId, name: spaceSources.name,
    kind: spaceSources.kind, mimeType: spaceSources.mimeType, size: spaceSources.size, url: spaceSources.url,
    assetId: spaceSources.assetId, extractionStatus: spaceSources.extractionStatus, deletedAt: spaceSources.deletedAt,
    createdAt: spaceSources.createdAt, updatedAt: spaceSources.updatedAt }).from(spaceSources).where(where)
    .orderBy(desc(spaceSources.createdAt), desc(spaceSources.id)).offset(page.offset).limit(page.limit).all()
  return { items, total, nextOffset: page.offset + items.length < total ? page.offset + items.length : null }
}
export function readSpaceSource(input: { id: string; from?: number; to?: number }) {
  const row = requireSource(input.id), totalLength = row.contentText?.length ?? 0
  const from = Math.max(0, Math.min(totalLength, Math.floor(input.from ?? 0)))
  const to = Math.max(from, Math.min(totalLength, Math.floor(input.to ?? from + 16000), from + 32000))
  return { source: sourceOutput(row), text: row.contentText === null ? null : row.contentText.slice(from, to), from, to, totalLength, hasMore: to < totalLength, extractionStatus: row.extractionStatus }
}
export async function openSpaceSource(id: string) {
  const row = requireSource(id)
  if (row.kind === "link") {
    const url = new URL(row.url!)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Only HTTP(S) references without credentials are supported")
    try { await getRuntime().native.openExternal(url.href) }
    catch (error) {
      // Headless server: no browser here; the desktop split (S16) opens the URL on the Mac.
      if (!isCapabilityError(error)) throw error
      return { success: true as const, opened: false as const, kind: "link" as const, url: url.href }
    }
    return { success: true as const }
  }
  const store = getAssetStore()
  let path: string
  if (row.assetId) {
    // Portable source (S15): the store confines the id to the assets root.
    const file = store.resolveFile(row.assetId)
    if (!file) throw new Error("Source file is unavailable on this device")
    path = file.path
  } else {
    if (!row.localPath) throw new Error("Source file is unavailable on this device")
    path = realpathSync(row.localPath)
    const root = realpathSync(join(sourceRoot(), row.id)), rel = relative(root, path)
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep) || !statSync(path).isFile()) throw new Error("Source path is outside managed storage")
  }
  // A recorded path that left managed storage (assets root or the legacy per-source folder) is refused even when the asset itself resolves.
  if (row.localPath && !isInsideRootSync(store.roots().assets, row.localPath) && !isInsideRootSync(join(sourceRoot(), row.id), row.localPath)) throw new Error("Source path is outside managed storage")
  const identity = { assetId: row.assetId ?? null, url: row.assetId ? assetUrl(row.assetId) : null }
  try { await getRuntime().native.openPath(path) }
  catch (error) {
    // Headless server: nothing can open a file here; the desktop split (S16) streams it by id instead.
    if (!isCapabilityError(error)) throw error
    return { success: true as const, opened: false as const, ...identity }
  }
  return { success: true as const, opened: true as const, ...identity }
}
export function deleteSpaceSource(id: string) {
  requireSource(id)
  getDatabase().update(spaceSources).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(spaceSources.id, id)).run()
  changed(); return { success: true as const }
}

export { validatePageSpaceMove, reparentDeletedPageChildren } from "./page-relations"
export function pageLocation(entryId: string) {
  const page = requirePage(entryId), db = getDatabase()
  const metadata = db.select().from(spaceEntryMetadata).where(eq(spaceEntryMetadata.entryId, entryId)).get()
  const parent = metadata?.parentEntryId ? db.select().from(diaryEntries).where(eq(diaryEntries.id, metadata.parentEntryId)).get() : null
  return { parent: parent && !parent.deletedAt && parent.spaceId === page.spaceId ? { id: parent.id, title: parent.title } : null,
    parentEntryId: parent && !parent.deletedAt && parent.spaceId === page.spaceId ? parent.id : null }
}
export function restorePageComment(id: string) {
  const db = getDatabase(), row = db.select().from(spaceComments).where(eq(spaceComments.id, id)).get()
  if (!row) throw new Error("Comment not found")
  requirePage(row.entryId)
  const restored = db.update(spaceComments).set({ deletedAt: null, updatedAt: new Date() }).where(eq(spaceComments.id, id)).returning().get()!
  changed(); return commentOutput(restored)
}
export function restoreSpaceSource(id: string) {
  const db = getDatabase(), row = db.select().from(spaceSources).where(eq(spaceSources.id, id)).get()
  if (!row) throw new Error("Source not found")
  requireSpace(row.spaceId)
  const restored = db.update(spaceSources).set({ deletedAt: null, updatedAt: new Date() }).where(eq(spaceSources.id, id)).returning().get()!
  changed(); return sourceOutput(restored)
}
