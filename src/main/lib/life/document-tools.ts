import { z } from "zod"
import { createHash, randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { getDatabase } from "../db"
import { chats, diaryAiOperations, spaceComments } from "../db/schema"
import * as diary from "./diary"
import * as spaces from "./diary-workspace"
import * as library from "./space-library"
import { searchTimeZone } from "./zoned-dates"
import { isDocumentChat } from "./document-chat"
import { readContextRange, type DocumentContext } from "../../../shared/document-context"

export const documentToolShape = {
  action: z.enum(["list_spaces", "create_space", "update_space", "list_folders", "create_folder", "update_folder", "list", "search", "read", "read_context", "create", "patch", "append", "move", "list_sources", "read_source", "list_comments", "add_comment", "resolve_comment", "create_subpage", "set_parent", "list_children"]),
  operationId: z.string().min(1).max(120).optional().describe("Unique logical mutation step; reuse on retry"),
  spaceId: z.string().optional(), entryId: z.string().optional(), folderId: z.string().nullable().optional(),
  sourceId: z.string().optional(), commentId: z.string().optional(), parentEntryId: z.string().nullable().optional(),
  body: z.string().max(20000).optional(), quote: z.string().max(2_000_000).optional(), resolved: z.boolean().optional(),
  parentId: z.string().nullable().optional(), name: z.string().optional(), title: z.string().optional(),
  description: z.string().optional(), instructions: z.string().optional(),
  contentMarkdown: z.string().max(2_000_000).optional(),
  oldText: z.string().optional(), newText: z.string().optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  query: z.string().optional(), offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  from: z.number().int().nonnegative().optional(), to: z.number().int().nonnegative().optional(),
  dateFrom: z.string().optional(), dateTo: z.string().optional(), date: z.string().optional(),
  sort: z.enum(["created", "updated"]).optional(), latest: z.boolean().optional(),
}
// i18n-ignore: tool text read by the AI model, not shown to the user
export const DOCUMENT_TOOL_DESCRIPTION = "Manage Gora document spaces, nested folders and Markdown entries. Search/read ALL spaces. list/search: query (words in any order, any case, endings folded; a date like «23.11», «21 ноября», «вчера» also finds pages made or changed that day), dateFrom/dateTo/date YYYY-MM-DD in the owner's zone, sort created|updated (default updated, newest first, pinned pages do not jump ahead), latest:true for the newest page; results carry createdAt/updatedAt and a snippet. If a search in one space finds nothing, search without spaceId. Read_context accesses the immutable open-page snapshot. Mutations require operationId; entry edits and moves require expectedRevision from read. Patch takes contentMarkdown or unique oldText/newText. aiCanEdit=false or 0 protects an entry's text, title and non-location properties from AI edits and forbids deletion. It still permits location-only move using spaceId/folderId, without changing text, title or other properties. Do not ask to enable aiCanEdit merely to sort or move entries. Never retry conflicts blindly. Sources support list_sources/read_source; only extracted text is readable, unsupported binary files and HTTP(S) references are not fetched. Use list_children/create_subpage/set_parent for page hierarchy and list_comments/add_comment/resolve_comment for local comments; these mutations still require edit permission and acknowledged expectedRevision. No deletion tool: use the UI confirmation."
type Input = z.infer<ReturnType<typeof schema>>
function schema() { return z.object(documentToolShape) }
const mutations = new Set(["create_space", "update_space", "create_folder", "update_folder", "create", "patch", "append", "move", "add_comment", "resolve_comment", "create_subpage", "set_parent"])
const requireValue = (value: string | undefined | null, name: string) => {
  if (!value?.trim()) throw new Error(`${name} is required`)
  return value
}
function entryRevision(input: Input) {
  if (input.expectedRevision === undefined) throw new Error("expectedRevision is required; read the entry first")
  return input.expectedRevision
}

export function createDocumentToolHandler(chatId: string, context: DocumentContext) {
  // Keep a request-owned copy. Neither subsequent turns nor tab switches can retarget it.
  const snapshot = structuredClone(context)
  return createDocumentHandler(chatId, snapshot, snapshot.requestId)
}

export function createHubDocumentToolHandler(chatId: string, requestId: string = randomUUID()) {
  return createDocumentHandler(chatId, null, requestId)
}

function createDocumentHandler(chatId: string, snapshot: DocumentContext | null, requestId: string) {
  return async (raw: Record<string, unknown>) => {
    let input: Input | undefined
    try {
      if (snapshot) {
        if (!isDocumentChat(chatId)) throw new Error("Document tools require a document conversation")
      } else {
        const source = getDatabase().select({kind:chats.kind,archivedAt:chats.archivedAt,deletedAt:chats.deletedAt}).from(chats).where(eq(chats.id,chatId)).get()
        if (source?.kind !== "hub" || source.archivedAt || source.deletedAt) throw new Error("Hub document tools require an active Hub conversation")
      }
      input = schema().parse(raw)
      if (!snapshot && ["create", "move", "create_folder", "update_space", "list_sources"].includes(input.action)) requireValue(input.spaceId, "spaceId")
      if (!snapshot && input.action === "read_context") throw new Error("Hub has no open-page snapshot; use read with an explicit entryId")
      const perform = () => execute(input!, snapshot)
      let result: unknown
      if (mutations.has(input.action)) {
        const step = requireValue(input.operationId, "operationId")
        const id = `${chatId}:${requestId}:${step}`
        const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex")
        const db = getDatabase()
        result = db.transaction(tx => {
          const previous = tx.select().from(diaryAiOperations).where(eq(diaryAiOperations.id, id)).get()
          if (previous) {
            if (previous.requestHash !== hash) throw new Error("operationId already used for a different operation")
            return JSON.parse(previous.result)
          }
          const value = perform()
          tx.insert(diaryAiOperations).values({ id, requestHash: hash, result: JSON.stringify(value) }).run()
          return value
        })
      } else result = perform()
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }] }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: message.includes("REVISION_CONFLICT") ? "REVISION_CONFLICT" : message,
        ...(input?.entryId && message.includes("CONFLICT") ? { entryId: input.entryId, proposedMarkdown: input.contentMarkdown,
          oldText: input.oldText, newText: input.newText } : {}) }) }] }
    }
  }
}

function requireAiPage(id: string, revision: number) {
  const entry = diary.getDiaryEntry(id)
  if (!entry || entry.deletedAt) throw new Error("Entry not found")
  spaces.validateDiaryLocation(entry.spaceId, entry.folderId)
  if (!entry.aiCanEdit) throw new Error("AI_EDIT_FORBIDDEN")
  if (entry.revision !== revision) throw new Error("REVISION_CONFLICT")
  if (entry.legacyConflict) throw new Error("LEGACY_CONTENT_CONFLICT")
  const draft = spaces.getDiaryDraft(id)
  if (draft && ((draft.title !== undefined && draft.title !== entry.title) || draft.contentMarkdown !== (entry.contentMarkdown ?? entry.content))) throw new Error("DIRTY_DRAFT_CONFLICT")
  return entry
}

function execute(input: Input, context: DocumentContext | null): unknown {
  const spaceId = input.spaceId ?? context?.spaceId ?? ""
  switch (input.action) {
    case "list_sources": return library.listSpaceSources({ spaceId, offset: input.offset, limit: input.limit })
    case "read_source": return library.readSpaceSource({ id: requireValue(input.sourceId, "sourceId"), from: input.from, to: input.to })
    case "list_children": return library.listChildPages(requireValue(input.entryId, "entryId"))
    case "list_comments": return library.listPageComments(requireValue(input.entryId, "entryId"))
    case "create_subpage": {
      const id = requireValue(input.parentEntryId, "parentEntryId"), revision = entryRevision(input)
      requireAiPage(id, revision)
      return library.createChildPage({ parentEntryId: id, title: requireValue(input.title, "title"), contentMarkdown: input.contentMarkdown, expectedRevision: revision })
    }
    case "set_parent": {
      const id = requireValue(input.entryId, "entryId"), revision = entryRevision(input)
      requireAiPage(id, revision)
      if (input.parentEntryId === undefined) throw new Error("parentEntryId is required; use null to detach")
      return library.setPageParent({ entryId: id, parentEntryId: input.parentEntryId, expectedRevision: revision })
    }
    case "add_comment": {
      const id = requireValue(input.entryId, "entryId"), revision = entryRevision(input)
      requireAiPage(id, revision)
      return library.addPageComment({ entryId: id, body: requireValue(input.body, "body"), revision, quote: input.quote, from: input.from, to: input.to })
    }
    case "resolve_comment": {
      const id = requireValue(input.commentId, "commentId"), revision = entryRevision(input)
      const comment = getDatabase().select().from(spaceComments).where(eq(spaceComments.id, id)).get()
      if (!comment || comment.deletedAt || (input.entryId && input.entryId !== comment.entryId)) throw new Error("Comment not found")
      requireAiPage(comment.entryId, revision)
      if (input.resolved === undefined) throw new Error("resolved is required")
      return library.resolvePageComment({ id, resolved: input.resolved })
    }
    case "read_context": {
      if (!context) throw new Error("Hub has no open-page snapshot; use read with an explicit entryId")
      return readContextRange(context, input.from, input.to)
    }
    case "list_spaces": return spaces.listDocumentSpaces()
    case "create_space": return spaces.createDocumentSpace({ name: requireValue(input.name, "name"), description: input.description, instructions: input.instructions })
    case "update_space": return spaces.updateDocumentSpace({ id: spaceId, name: input.name, description: input.description, instructions: input.instructions })
    case "list_folders": return diary.listDiaryFolders().filter(f => !input.spaceId || f.spaceId === input.spaceId)
    case "create_folder": return diary.createDiaryFolder({ name: requireValue(input.name, "name"), spaceId, parentId: input.parentId })
    case "update_folder": return diary.updateDiaryFolder({ id: requireValue(input.folderId, "folderId"), name: input.name, parentId: input.parentId, spaceId: input.spaceId, expectedRevision: input.expectedRevision, actor: "ai" })
    case "list": case "search": {
      const limit = input.limit ?? 40, offset = input.offset ?? 0
      const latest = input.latest === true
      const entries = diary.listDiaryEntries({ spaceId: input.spaceId, folderId: input.folderId, search: input.query,
        includeHidden: true, limit: latest ? 1 : limit + 1, offset, omitContent: true,
        from: input.dateFrom, to: input.dateTo, date: input.date, latest, sort: input.sort ?? (latest ? "created" : "updated"),
        timeZone: searchTimeZone() })
      return { entries: entries.slice(0, limit), nextOffset: entries.length > limit ? offset + limit : null }
    }
    case "read": {
      const entry = diary.getDiaryEntry(requireValue(input.entryId, "entryId"))
      if (!entry) throw new Error("Entry not found")
      const markdown = entry.contentMarkdown ?? entry.content
      const from = Math.min(markdown.length, input.from ?? 0), to = Math.max(from, Math.min(markdown.length, input.to ?? from + 16000, from + 32000))
      return { ...entry, contentHtml: undefined, content: undefined, alternativeContent: undefined, alternativeHtml: undefined, contentMarkdown: markdown.slice(from, to),
        from, to, totalLength: markdown.length, hasMore: to < markdown.length, url: `gora-document:${entry.id}` }
    }
    case "create": return diary.createDiaryEntry({ title: requireValue(input.title, "title"), contentMarkdown: input.contentMarkdown ?? "", spaceId, folderId: input.folderId })
    case "move": return diary.updateDiaryEntry({ id: requireValue(input.entryId, "entryId"), spaceId,
      folderId: input.folderId ?? null, expectedRevision: entryRevision(input), actor: "ai" })
    case "patch": case "append": {
      const id = requireValue(input.entryId, "entryId")
      const entry = diary.getDiaryEntry(id)
      if (!entry) throw new Error("Entry not found")
      let content = input.contentMarkdown
      const previous = entry.contentMarkdown ?? entry.content
      if (input.action === "append") content = previous + (previous ? "\n\n" : "") + (content ?? "")
      if (input.oldText !== undefined) {
        if (!input.oldText || previous.split(input.oldText).length !== 2) throw new Error("oldText must match exactly once")
        content = previous.replace(input.oldText, () => input.newText ?? "")
      }
      if (content === undefined && input.title === undefined) throw new Error("Provide contentMarkdown, oldText/newText or title")
      input.contentMarkdown = content
      return diary.updateDiaryEntry({ id, title: input.title, contentMarkdown: content,
        expectedRevision: entryRevision(input), actor: "ai" })
    }
  }
}
