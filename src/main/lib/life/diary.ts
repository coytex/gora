import { validatePageSpaceMove, reparentDeletedPageChildren } from "./page-relations"
import { revisionConflict } from "./revision-conflict"
import { moduleOn } from "../modules/config"
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  isNull,
  isNotNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm"
import { getDatabase, unicodeLikeSql } from "../db"
import { diaryEntries, diaryFolders, diaryHistory } from "../db/schema"
import { broadcastLifeChanged } from "./broadcast"
import { monthDay, toYmd } from "./dates"
import { dayRangeMs, daysRangeMs, parseSearch, snippetAround } from "./search-query"
import { dayBounds, searchTimeZone, ymdInZone } from "./zoned-dates"
import { currentIntlLocale } from "../i18n"
import { legacyDiaryMarkdown, markdownPlainText } from "../../../shared/diary-markdown"
import { DEFAULT_DIARY_SPACE_ID, validateDiaryLocation, getDiaryDraft } from "./diary-workspace"

function encodeAttachments(value: unknown[] | undefined): string {
  return JSON.stringify(value ?? [])
}

/** A protected entry may be organized without granting permission to edit it. */
function isLocationOnlyUpdate(
  input: Record<string, unknown>,
  locationKeys: readonly string[],
  expectationKeys: readonly string[] = [],
): boolean {
  const allowed = new Set(["id", "actor", "expectedRevision", ...locationKeys, ...expectationKeys])
  // Require an explicit location: a no-op update is also used by deletion.
  return locationKeys.some(key => input[key] !== undefined) &&
    Object.entries(input).every(([key, value]) => value === undefined || allowed.has(key))
}

function hiddenFolderIds(): Set<string> {
  const db = getDatabase()
  const folders = db.select().from(diaryFolders).all()
  const byParent = new Map<string | null, string[]>()
  for (const f of folders) {
    const key = f.parentId ?? null
    const list = byParent.get(key) ?? []
    list.push(f.id)
    byParent.set(key, list)
  }
  const hidden = new Set<string>()
  const markSubtree = (id: string) => {
    if (hidden.has(id)) return
    hidden.add(id)
    for (const child of byParent.get(id) ?? []) markSubtree(child)
  }
  for (const f of folders) {
    if (f.hiddenFromList) markSubtree(f.id)
  }
  return hidden
}

export function listDiaryFolders(input?: { spaceId?: string }) {
  const db = getDatabase()
  return db
    .select()
    .from(diaryFolders)
    .where(and(isNull(diaryFolders.deletedAt),input?.spaceId ? eq(diaryFolders.spaceId,input.spaceId) : undefined))
    .orderBy(asc(diaryFolders.position))
    .all()
}

export function createDiaryFolder(input: {
  spaceId?: string
  name: string
  icon?: string | null
  parentId?: string | null
  position?: number
  hiddenFromList?: boolean
}) {
  const db = getDatabase()
  validateDiaryLocation(input.spaceId ?? DEFAULT_DIARY_SPACE_ID, input.parentId)
  const row = db
    .insert(diaryFolders)
    .values({
      spaceId: input.spaceId ?? DEFAULT_DIARY_SPACE_ID,
      name: input.name,
      icon: input.icon ?? null,
      parentId: input.parentId ?? null,
      position: input.position ?? 0,
      hiddenFromList: input.hiddenFromList ? 1 : 0,
    })
    .returning()
    .get()
  broadcastLifeChanged("diary", "folder_create")
  return row
}

export function updateDiaryFolder(input: {
  deletedAt?: Date | null
  expectedRevision?: number
  spaceId?: string
  actor?: "user" | "ai"
  id: string
  name?: string
  icon?: string | null
  parentId?: string | null
  position?: number
  hiddenFromList?: boolean
}) {
  const db = getDatabase()
  return db.transaction(() => {
  const existing = db.select().from(diaryFolders).where(eq(diaryFolders.id,input.id)).get()
  if (!existing) throw new Error("Folder not found")
  if(input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) throw revisionConflict("folder")
  const all = db.select().from(diaryFolders).all(); const subtree = new Set([input.id]); let changed=true
  while(changed) { changed=false; for(const f of all) if(f.parentId && subtree.has(f.parentId) && !subtree.has(f.id)) {subtree.add(f.id);changed=true} }
  if(input.parentId && subtree.has(input.parentId)) throw new Error("Folder cycle")
  const spaceId=input.spaceId ?? existing.spaceId; validateDiaryLocation(spaceId,input.parentId)
  if(spaceId !== existing.spaceId && input.parentId === undefined) input={...input,parentId:null}
  if (spaceId !== existing.spaceId) validatePageSpaceMove(db.select().from(diaryEntries).all().filter(entry => entry.folderId && subtree.has(entry.folderId)).map(entry => entry.id), spaceId)
  db.insert(diaryHistory).values({entryId:"folder:"+existing.id,revision:existing.revision,snapshot:JSON.stringify(existing),actor:input.actor ?? "user"}).run()
  if(input.actor === "ai") {
    for(const entry of db.select().from(diaryEntries).all()) {
      if(!entry.folderId || !subtree.has(entry.folderId)) continue
      if(!entry.aiCanEdit && !isLocationOnlyUpdate(input, ["spaceId", "parentId"])) throw new Error("AI_EDIT_FORBIDDEN")
      const draft=getDiaryDraft(entry.id)
      if(draft && ((draft.title !== undefined && draft.title !== entry.title) || draft.contentMarkdown !== (entry.contentMarkdown ?? legacyDiaryMarkdown(entry.content,entry.contentHtml).markdown))) throw new Error("DIRTY_DRAFT_CONFLICT")
    }
  }
  if(spaceId !== existing.spaceId) db.transaction(tx => { for(const id of subtree) {for (const entry of tx.select().from(diaryEntries).where(eq(diaryEntries.folderId,id)).all()) tx.insert(diaryHistory).values({entryId:entry.id,revision:entry.revision,snapshot:JSON.stringify(entry),actor:input.actor ?? "user"}).run();tx.update(diaryFolders).set({spaceId}).where(eq(diaryFolders.id,id)).run();tx.update(diaryEntries).set({spaceId,revision:sql`${diaryEntries.revision}+1`}).where(eq(diaryEntries.folderId,id)).run()} })
  const patch: Record<string, unknown> = { updatedAt: new Date(),revision:existing.revision+1 }
  if(input.deletedAt !== undefined) patch.deletedAt=input.deletedAt
  if (input.name !== undefined) patch.name = input.name
  if (input.icon !== undefined) patch.icon = input.icon
  if (input.parentId !== undefined) patch.parentId = input.parentId
  if (input.position !== undefined) patch.position = input.position
  if (input.hiddenFromList !== undefined) {
    patch.hiddenFromList = input.hiddenFromList ? 1 : 0
  }
  const row = db
    .update(diaryFolders)
    .set(patch)
    .where(eq(diaryFolders.id, input.id))
    .returning()
    .get()
  broadcastLifeChanged("diary", "folder_update")
  return row
  })
}

export function deleteDiaryFolder(id:string, opts?:{actor?:"user"|"ai";expectedRevision?:number}) {
  const db = getDatabase()
  return db.transaction(() => {
    const folder = db.select().from(diaryFolders).where(eq(diaryFolders.id, id)).get()
    if (!folder || folder.deletedAt) throw new Error("Folder not found")
    // Validate the parent before changing anything; old orphaned trees fall back to root.
    const parent = folder.parentId
      ? db.select().from(diaryFolders).where(eq(diaryFolders.id, folder.parentId)).get()
      : null
    const parentId = parent && !parent.deletedAt && parent.spaceId === folder.spaceId ? parent.id : null
    const row = updateDiaryFolder({ id, ...opts, deletedAt: new Date() })
    for (const child of db.select().from(diaryFolders).where(and(eq(diaryFolders.parentId, id), isNull(diaryFolders.deletedAt))).all()) {
      updateDiaryFolder({ id: child.id, parentId, expectedRevision: child.revision, actor: opts?.actor })
    }
    for (const entry of db.select().from(diaryEntries).where(and(eq(diaryEntries.folderId, id), isNull(diaryEntries.deletedAt))).all()) {
      updateDiaryEntry({ id: entry.id, folderId: parentId, expectedRevision: entry.revision, actor: opts?.actor })
    }
    broadcastLifeChanged("diary", "folder_delete")
    return { success: true, revision: row.revision }
  })
}

/** Unicode-aware case-insensitive LIKE (SQLite lower() only folds ASCII). */
function unicodeLike(column: unknown, pattern: string) {
  return unicodeLikeSql(column, pattern)
}

/**
 * Which diary pages the normal listing shows. Shared with every summary built on
 * the diary (writing streak, "on this day", "written today") so they cannot drift
 * from the list: soft-deleted pages are out (or the only ones, for the trash), an
 * optional space and folder scope it, and a listing not inside one folder leaves
 * out hidden folders and their subtrees.
 */
export function diaryVisibilityConditions(input?: {
  spaceId?: string
  folderId?: string | null
  deletedOnly?: boolean
  includeHidden?: boolean
}): (SQL | undefined)[] {
  const conditions: (SQL | undefined)[] = [input?.deletedOnly ? isNotNull(diaryEntries.deletedAt) : isNull(diaryEntries.deletedAt)]
  if(input?.spaceId) conditions.push(eq(diaryEntries.spaceId,input.spaceId))

  if (input?.folderId) {
    conditions.push(eq(diaryEntries.folderId, input.folderId))
  }

  // All-entries aggregate excludes hidden folders and their subtrees
  if (!input?.folderId && !input?.includeHidden) {
    const hidden = hiddenFolderIds()
    if (hidden.size > 0) {
      conditions.push(
        or(
          isNull(diaryEntries.folderId),
          notInArray(diaryEntries.folderId, [...hidden]),
        ),
      )
    }
  }
  return conditions
}

export type DiarySort = "created" | "updated"

export interface DiaryListInput {
  spaceId?: string
  offset?: number
  deletedOnly?: boolean
  includeHidden?: boolean
  folderId?: string | null
  search?: string
  pinned?: boolean
  limit?: number
  /** List views only need metadata; skip the (large) body columns. */
  omitContent?: boolean
  /** Days YYYY-MM-DD (owner's zone): entries created or changed inside the range. */
  from?: string
  to?: string
  /** One day YYYY-MM-DD, same as from = to. */
  date?: string
  /** Explicit order, newest first. With it (or a search) pinned pages do not jump to the top. */
  sort?: DiarySort
  /** The newest entry: sort by creation, one result unless a limit is given. */
  latest?: boolean
  /** The owner's zone for from/to/date and date-like search words. */
  timeZone?: string
}

const inRange = (column: typeof diaryEntries.createdAt | typeof diaryEntries.updatedAt, range: { startMs: number; endMs: number }) =>
  and(gte(column, new Date(range.startMs)), lte(column, new Date(range.endMs)))

/**
 * A search phrase becomes words (each in the title or the text, Russian endings folded,
 * any case) plus the days it names. A day matches pages created or changed that day,
 * or whose title carries the date as written.
 */
function diarySearchPlan(search: string, zone: string, mode: "all" | "any") {
  const parsed = parseSearch(search, zone)
  const wordHit = (token: string) => or(unicodeLike(diaryEntries.title, `%${token}%`), unicodeLike(diaryEntries.content, `%${token}%`))!
  const dayRanges = daysRangeMs(zone, parsed.days)
  const dayHit = [
    ...dayRanges.flatMap((range) => [inRange(diaryEntries.createdAt, range), inRange(diaryEntries.updatedAt, range)]),
    ...parsed.literals.map((text) => unicodeLike(diaryEntries.title, `%${text}%`)),
  ].filter(Boolean)
  const words = parsed.tokens.map(wordHit)
  const parts: SQL[] = []
  if (dayHit.length) parts.push(or(...dayHit)!)
  if (words.length) parts.push(mode === "all" ? and(...words)! : or(...words)!)
  const score = parsed.tokens.length
    ? sql<number>`(${sql.join(parsed.tokens.map((token) => sql`(CASE WHEN ${unicodeLike(diaryEntries.title, `%${token}%`)} THEN 3 ELSE 0 END + CASE WHEN ${unicodeLike(diaryEntries.content, `%${token}%`)} THEN 1 ELSE 0 END)`), sql` + `)})`
    : null
  return { parsed, where: parts.length ? and(...parts)! : undefined, score }
}

type DiaryRow = typeof diaryEntries.$inferSelect
export type DiarySummary = Omit<DiaryRow, "content" | "contentHtml" | "contentMarkdown"> & { snippet?: string }
export function listDiaryEntries(input: DiaryListInput & { omitContent: true }): DiarySummary[]
export function listDiaryEntries(input?: DiaryListInput): DiaryRow[] | DiarySummary[]
export function listDiaryEntries(input?: DiaryListInput): DiaryRow[] | DiarySummary[] {
  const db = getDatabase()
  const zone = searchTimeZone(input?.timeZone)
  const latest = input?.latest === true
  const limit = Math.max(1, Math.min(input?.limit ?? (latest ? 1 : 200), 1000))
  const conditions = diaryVisibilityConditions(input)

  if (input?.pinned) conditions.push(eq(diaryEntries.isPinned, 1))

  const range = dayRangeMs(zone, input?.date ?? input?.from, input?.date ?? input?.to)
  if (range) conditions.push(or(inRange(diaryEntries.createdAt, range), inRange(diaryEntries.updatedAt, range)))

  const search = input?.search?.trim() ?? ""
  const offset = Math.max(0, input?.offset ?? 0)
  const sort: DiarySort | undefined = input?.sort ?? (latest ? "created" : undefined)
  const column = sort === "created" ? diaryEntries.createdAt : diaryEntries.updatedAt

  const run = (mode: "all" | "any") => {
    const plan = search ? diarySearchPlan(search, zone, mode) : null
    const where = and(...conditions, plan?.where)
    // Ranked by words found (title first), then newest; pinned pages float only in the plain default list.
    const order = sort || plan
      ? [...(plan?.score && !sort ? [desc(plan.score)] : []), desc(column), desc(diaryEntries.createdAt)]
      : [desc(diaryEntries.isPinned), desc(diaryEntries.createdAt)]
    const rows = input?.omitContent
      ? (() => {
        const { content: _content, contentHtml: _contentHtml, contentMarkdown: _contentMarkdown, ...summaryColumns } = getTableColumns(diaryEntries)
        return db
          .select({ ...summaryColumns, snippet: sql<string>`substr(${diaryEntries.content},1,4000)` })
          .from(diaryEntries).where(where).orderBy(...order).limit(limit).offset(offset).all()
          .map((row) => ({ ...row, snippet: search || plan ? snippetAround(row.snippet ?? "", plan?.parsed.tokens ?? []) : (row.snippet ?? "").slice(0, 180) }))
      })()
      : db.select().from(diaryEntries).where(where).orderBy(...order).limit(limit).offset(offset).all()
    return { rows, tokens: plan?.parsed.tokens.length ?? 0 }
  }
  const first = run("all")
  // A long natural phrase rarely has every word in one page: fall back to any word, best matches first.
  if (first.rows.length === 0 && offset === 0 && first.tokens > 1) return run("any").rows
  return first.rows
}

export function getDiaryEntry(id: string) {
  const db = getDatabase()
  const row = db.select().from(diaryEntries).where(eq(diaryEntries.id, id)).get()
  if(!row) return undefined
  const legacy=legacyDiaryMarkdown(row.content,row.contentHtml)
  return {...row, legacyConflict:row.contentFormat === "markdown" && (markdownPlainText(row.contentMarkdown ?? "") !== row.content || !!row.contentHtml), alternativeContent:row.content, alternativeHtml:row.contentHtml, contentMarkdown:row.contentMarkdown ?? legacy.markdown, conversionWarning:row.contentMarkdown === null ? legacy.warning : markdownPlainText(row.contentMarkdown) !== row.content || row.contentHtml ? "External legacy fields conflict with Markdown; both variants are retained in history on save." : null}
}

/** «23.11.2026, понедельник» for a Russian interface (the date as written is what a search for «23.11» finds); a plain long date otherwise. */
export function dailyEntryTitle(ymd: string): string {
  const noon = new Date(`${ymd}T12:00:00Z`)
  const locale = currentIntlLocale()
  if (locale.startsWith("ru")) {
    const [y, m, d] = ymd.split("-")
    return `${d}.${m}.${y}, ${new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(noon)}`
  }
  return new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(noon)
}

/** Open or create today's diary entry (matched by createdAt day in the owner's zone). */
export function ensureDailyEntry(
  date: Date = new Date(),
  opts?: {
    actor?: "user" | "ai"
    /** The day to open (YYYY-MM-DD); default is the day of `date` in the owner's zone. */
    ymd?: string
    timeZone?: string
    content?: string
    mood?: number | null
    moodEnergy?: number | null
    moodStress?: number | null
  },
) {
  const db = getDatabase()
  // The owner's calendar day, not the server's: a page made at 22:00 Moscow time belongs to that day.
  const zone = searchTimeZone(opts?.timeZone)
  const ymd = opts?.ymd ?? ymdInZone(date.getTime(), zone)
  const { startMs, endMs } = dayBounds(ymd, zone)
  const dayStart = new Date(startMs)
  const nextDayStart = new Date(endMs + 1)
  const existing = db
    .select()
    .from(diaryEntries)
    .where(
      and(
        gte(diaryEntries.createdAt, dayStart),
        lt(diaryEntries.createdAt, nextDayStart),
        eq(diaryEntries.spaceId,DEFAULT_DIARY_SPACE_ID),
        isNull(diaryEntries.deletedAt),
      ),
    )
    .orderBy(desc(diaryEntries.createdAt))
    .limit(1)
    .get()
  if (existing) {
    if (
      opts?.mood != null ||
      opts?.moodEnergy != null ||
      opts?.moodStress != null ||
      (opts?.content && opts.content.trim())
    ) {
      const patch: {
        id: string
        actor?: "user" | "ai"
        mood?: number | null
        moodEnergy?: number | null
        moodStress?: number | null
        content?: string
      } = { id: existing.id,actor:opts?.actor }
      if (opts.mood != null) patch.mood = opts.mood
      if (opts.moodEnergy != null) patch.moodEnergy = opts.moodEnergy
      if (opts.moodStress != null) patch.moodStress = opts.moodStress
      if (opts.content?.trim()) {
        const body=existing.contentFormat === "markdown" ? existing.contentMarkdown : existing.content
        const sep=body?.trim() ? "\n\n" : ""
        patch.content=`${body ?? ""}${sep}${opts.content.trim()}`
      }
      return updateDiaryEntry(patch)
    }
    return existing
  }

  const title = dailyEntryTitle(ymd)
  return createDiaryEntry({
    title,
    content: opts?.content ?? "",
    mood: opts?.mood ?? null,
    moodEnergy: opts?.moodEnergy ?? null,
    moodStress: opts?.moodStress ?? null,
  })
}

export function createDiaryEntry(input: {
  spaceId?: string
  contentMarkdown?: string
  title: string
  content?: string
  contentHtml?: string | null
  folderId?: string | null
  mood?: number | null
  moodEnergy?: number | null
  moodStress?: number | null
  attachments?: unknown[]
  aiCanEdit?: boolean
}) {
  const db = getDatabase()
  validateDiaryLocation(input.spaceId ?? DEFAULT_DIARY_SPACE_ID,input.folderId)
  const row = db
    .insert(diaryEntries)
    .values({
      spaceId: input.spaceId ?? DEFAULT_DIARY_SPACE_ID,
      contentMarkdown: input.contentMarkdown ?? null,
      contentFormat: input.contentMarkdown !== undefined ? "markdown" : null,
      title: input.title,
      content: input.contentMarkdown !== undefined ? markdownPlainText(input.contentMarkdown) : input.content ?? "",
      contentHtml: input.contentHtml ?? null,
      folderId: input.folderId ?? null,
      mood: input.mood ?? null,
      moodEnergy: input.moodEnergy ?? null,
      moodStress: input.moodStress ?? null,
      attachments: encodeAttachments(input.attachments),
      aiCanEdit: input.aiCanEdit === false ? 0 : 1,
    })
    .returning()
    .get()
  broadcastLifeChanged("diary", "entry_create")
  return row
}

export function updateDiaryEntry(input: {
  expectedTitle?: string
  expectedMarkdown?: string
  spaceId?: string
  contentMarkdown?: string
  expectedRevision?: number
  actor?: "user" | "ai"
  resolveLegacyConflict?: boolean
  id: string
  title?: string
  content?: string
  contentHtml?: string | null
  folderId?: string | null
  isPinned?: boolean
  isFavorite?: boolean
  mood?: number | null
  moodEnergy?: number | null
  moodStress?: number | null
  attachments?: unknown[]
  aiCanEdit?: boolean
}) {
  const db = getDatabase()
  const existing=db.select().from(diaryEntries).where(eq(diaryEntries.id,input.id)).get()
  if(!existing || existing.deletedAt) throw new Error("Entry not found")
  if(existing.contentFormat === "markdown" && (markdownPlainText(existing.contentMarkdown ?? "") !== existing.content || existing.contentHtml) && !input.resolveLegacyConflict) throw new Error("LEGACY_CONTENT_CONFLICT")
  if(input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) throw revisionConflict()
  if(input.expectedTitle !== undefined && input.expectedTitle !== existing.title) throw revisionConflict("title")
  if(!input.resolveLegacyConflict && input.expectedMarkdown !== undefined && input.expectedMarkdown !== (existing.contentMarkdown ?? legacyDiaryMarkdown(existing.content,existing.contentHtml).markdown)) throw revisionConflict("content")
  if(input.actor === "ai") {
    if(!existing.aiCanEdit && !isLocationOnlyUpdate(input, ["spaceId", "folderId"], ["expectedTitle", "expectedMarkdown"])) throw new Error("AI_EDIT_FORBIDDEN")
    const draft=getDiaryDraft(input.id); if(draft && ((draft.title !== undefined && draft.title !== existing.title) || draft.contentMarkdown !== (existing.contentMarkdown ?? legacyDiaryMarkdown(existing.content,existing.contentHtml).markdown))) throw new Error("DIRTY_DRAFT_CONFLICT")
  }
  if (input.spaceId !== undefined && input.spaceId !== existing.spaceId) validatePageSpaceMove([existing.id], input.spaceId)
  validateDiaryLocation(input.spaceId ?? existing.spaceId,input.folderId === undefined ? existing.folderId : input.folderId)
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  patch.revision=existing.revision+1
  if(input.spaceId !== undefined) patch.spaceId=input.spaceId
  if (input.title !== undefined) patch.title = input.title
  if (input.content !== undefined) patch.content = input.content
  if (input.contentHtml !== undefined) patch.contentHtml = input.contentHtml
  if (input.folderId !== undefined) patch.folderId = input.folderId
  if (input.mood !== undefined) patch.mood = input.mood
  if (input.moodEnergy !== undefined) patch.moodEnergy = input.moodEnergy
  if (input.moodStress !== undefined) patch.moodStress = input.moodStress
  if (input.attachments !== undefined) {
    patch.attachments = encodeAttachments(input.attachments)
  }
  if (input.isPinned !== undefined) patch.isPinned = input.isPinned ? 1 : 0
  if (input.isFavorite !== undefined) patch.isFavorite = input.isFavorite ? 1 : 0
  if (input.aiCanEdit !== undefined) patch.aiCanEdit = input.aiCanEdit ? 1 : 0

  if(input.contentMarkdown !== undefined || (existing.contentFormat === "markdown" && input.content !== undefined)) {
    const markdown=input.contentMarkdown ?? input.content!; patch.contentMarkdown=markdown; patch.contentFormat="markdown"; patch.content=markdownPlainText(markdown); patch.contentHtml=null
  }
  return db.transaction(tx => {
  tx.insert(diaryHistory).values({entryId:existing.id, revision:existing.revision, snapshot:JSON.stringify(existing), actor:input.actor ?? "user"}).run()
  const row = db
    .update(diaryEntries)
    .set(patch)
    .where(and(eq(diaryEntries.id,input.id),eq(diaryEntries.revision,existing.revision),eq(diaryEntries.title,existing.title),eq(diaryEntries.content,existing.content),existing.contentHtml === null ? isNull(diaryEntries.contentHtml) : eq(diaryEntries.contentHtml,existing.contentHtml),existing.contentMarkdown === null ? isNull(diaryEntries.contentMarkdown) : eq(diaryEntries.contentMarkdown,existing.contentMarkdown)))
    .returning()
    .get()
  if(!row) throw revisionConflict()
  broadcastLifeChanged("diary", "entry_update")
  return row
  })
}

export function appendDiaryEntry(id: string, text: string, opts?: {actor?:"user"|"ai";expectedRevision?:number}) {
  const existing = getDiaryEntry(id)
  if (!existing) throw new Error("Entry not found")
  const body=existing.contentFormat === "markdown" ? existing.contentMarkdown : existing.content
  const content=`${body ?? ""}${body?.trim() ? "\n\n" : ""}${text}`
  return updateDiaryEntry({id,content,actor:opts?.actor,expectedRevision:opts?.expectedRevision ?? existing.revision})
}

export function deleteDiaryEntry(id: string, opts?: {expectedRevision?:number;actor?:"user"|"ai"}) {
  const db=getDatabase(); return db.transaction(tx => { const row=updateDiaryEntry({id,...opts}); reparentDeletedPageChildren(id); tx.update(diaryEntries).set({deletedAt:new Date()}).where(eq(diaryEntries.id,id)).run(); broadcastLifeChanged("diary","entry_delete"); return {success:true,revision:row.revision} })
}
export function restoreDiaryEntry(input: {id:string;historyId:string;expectedRevision:number}) {
  const db=getDatabase(); const history=db.select().from(diaryHistory).where(eq(diaryHistory.id,input.historyId)).get(); const current=db.select().from(diaryEntries).where(eq(diaryEntries.id,input.id)).get()
  if(!history || history.entryId !== input.id || !current) throw new Error("History not found")
  if(current.revision !== input.expectedRevision) throw revisionConflict()
  const snapshot=JSON.parse(history.snapshot); for(const key of ["createdAt","updatedAt","deletedAt"]) if(snapshot[key]) snapshot[key]=new Date(snapshot[key])
  validatePageSpaceMove([input.id], snapshot.spaceId)
  validateDiaryLocation(snapshot.spaceId,snapshot.folderId)
  const row=db.transaction(tx=>{tx.insert(diaryHistory).values({entryId:current.id,revision:current.revision,snapshot:JSON.stringify(current)}).run();return tx.update(diaryEntries).set({...snapshot,revision:current.revision+1,updatedAt:new Date()}).where(and(eq(diaryEntries.id,input.id),eq(diaryEntries.revision,input.expectedRevision))).returning().get()}); if(!row) throw revisionConflict();broadcastLifeChanged("diary","entry_restore");return row
}

export function onThisDay(date: Date = new Date()) {
  // The diary module is off: nothing to look back on (its entries stay).
  if (!moduleOn("spaces")) return []
  const md = monthDay(date)
  const db = getDatabase()
  return db
    .select()
    .from(diaryEntries)
    .where(
      and(
        // The diary only: no trash, no other document spaces, no hidden folders.
        ...diaryVisibilityConditions({ spaceId: DEFAULT_DIARY_SPACE_ID }),
        lt(diaryEntries.createdAt, new Date(date.getFullYear(), 0, 1)),
        sql`strftime('%m-%d', ${diaryEntries.createdAt}, 'unixepoch', 'localtime') = ${md}`,
      ),
    )
    .all()
}

export function lifeOverview(days = 30) {
  if (!moduleOn("spaces")) return { heatmap: [] as Array<{ date: string; count: number; moodAvg: number | null; energyAvg: number | null; stressAvg: number | null }>, writingStreak: 0, entryCount: 0, days }
  const db = getDatabase()
  const since = new Date()
  since.setDate(since.getDate() - days)
  const entries = db
    .select()
    .from(diaryEntries)
    .where(
      and(
        // Same visibility as the diary list, or deleted/other-space pages would
        // bridge days and inflate the writing streak.
        ...diaryVisibilityConditions({ spaceId: DEFAULT_DIARY_SPACE_ID }),
        gte(diaryEntries.createdAt, since),
      ),
    )
    .all()

  const byDay = new Map<
    string,
    { mood: number[]; energy: number[]; stress: number[]; count: number }
  >()
  for (const e of entries) {
    if (!e.createdAt) continue
    const created =
      e.createdAt instanceof Date ? e.createdAt : new Date(Number(e.createdAt))
    if (Number.isNaN(created.getTime())) continue
    const key = toYmd(created)
    const bucket = byDay.get(key) ?? {
      mood: [],
      energy: [],
      stress: [],
      count: 0,
    }
    bucket.count += 1
    if (e.mood != null) bucket.mood.push(e.mood)
    if (e.moodEnergy != null) bucket.energy.push(e.moodEnergy)
    if (e.moodStress != null) bucket.stress.push(e.moodStress)
    byDay.set(key, bucket)
  }

  const heatmap = Array.from(byDay.entries())
    .map(([date, b]) => ({
      date,
      count: b.count,
      moodAvg: b.mood.length
        ? b.mood.reduce((a, n) => a + n, 0) / b.mood.length
        : null,
      energyAvg: b.energy.length
        ? b.energy.reduce((a, n) => a + n, 0) / b.energy.length
        : null,
      stressAvg: b.stress.length
        ? b.stress.reduce((a, n) => a + n, 0) / b.stress.length
        : null,
    }))
    .sort((a, b) => a.date.localeCompare(b.date))

  let streak = 0
  let cursor = toYmd()
  const daySet = new Set(byDay.keys())
  while (daySet.has(cursor)) {
    streak += 1
    const [y, m, d] = cursor.split("-").map(Number)
    const dt = new Date(y, m - 1, d)
    dt.setDate(dt.getDate() - 1)
    cursor = toYmd(dt)
  }

  return { heatmap, writingStreak: streak, entryCount: entries.length, days }
}

export function generateDiaryTitle(content: string): string {
  const text = content.replace(/\s+/g, " ").trim()
  if (!text) return "Untitled"
  const first = text.split(/[.!?\n]/)[0]?.trim() ?? text
  return first.slice(0, 80) || "Untitled"
}
