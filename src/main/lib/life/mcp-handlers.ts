/**
 * The hub's life tools: one zod schema per tool (a real `action` enum, the
 * fields each action reads), a handler that validates its own input (ACP's
 * ToolProxy calls execute without parsing the advertised schema) and one
 * description. The registry (hub-tools.ts) exposes them to Claude (MCP) and
 * to the ACP engines from this single definition.
 */
import { tm } from "../i18n"
import { and, desc, eq, isNull, like, or } from "drizzle-orm"
import { z } from "zod"
import { getPersonEntities, PERSON_ENTITY_KINDS } from "./person-entities"
import { normalizeRelationship, relationshipSchema } from "../../../shared/person-relationship"
import type { PersonProfile } from "../../../shared/person-profile"
import { getDatabase } from "../db"
import { goals, people, personInteractions, projects } from "../db/schema"
import { broadcastLifeChanged } from "./broadcast"
import { chatModes } from "./chat-modes"
import * as diaryLife from "./diary"
import { evoMemory } from "./evo-memory"
import { LlmUnavailableError, oneShotLlm } from "./hub-llm"
import * as habitsLife from "./habits"
import * as goalsLife from "./goals"
import { memoryGraph } from "./memory-graph"
import { recall } from "./recall"
import { searchTimeZone } from "./zoned-dates"
import { AGENT_VIEWER, isPrivateChat, isPrivateProject } from "../project-visibility"

/** Memory-graph metadata that points at a private project or one of its chats (projectId / chatId / sourceChatId). */
function metaNamesPrivate(meta: Record<string, unknown> | undefined): boolean {
  if (!meta) return false
  try {
    return Object.entries(meta).some(([key, value]) => typeof value === "string" && (
      (/projectid$/i.test(key) && isPrivateProject(value)) || (/chatid$/i.test(key) && isPrivateChat(value))))
  } catch {
    return true
  }
}
import * as peopleDossier from "./people-dossier"

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: true }

export interface LifeToolDefinition<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string
  description: string
  shape: S
  handler: (args: unknown) => Promise<ToolResult>
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] }
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text" as const, text: message }], isError: true as const }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const BATCH_CAP = 50

/** Validate and run: a schema violation or a thrown error becomes a tool error, never an exception. */
function guarded<S extends z.ZodRawShape>(shape: S, run: (args: z.infer<z.ZodObject<S>>) => Promise<ToolResult> | ToolResult) {
  const schema = z.object(shape)
  return async (raw: unknown): Promise<ToolResult> => {
    const parsed = schema.safeParse(raw ?? {})
    if (!parsed.success) return fail(parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "))
    try {
      return await run(parsed.data)
    } catch (error) {
      return fail(errorMessage(error))
    }
  }
}

function batch<T>(items: T[] | undefined, perform: (item: T) => unknown, label: string) {
  const results = (items ?? []).slice(0, BATCH_CAP).map((item, index) => {
    try {
      return { index, ok: true, [label]: perform(item) }
    } catch (error) {
      return { index, ok: false, error: errorMessage(error) }
    }
  })
  return ok({ results })
}

// ── diary ───────────────────────────────────────────────────────────────────

const diaryBatchEntry = z.object({
  title: z.string().optional(), contentMarkdown: z.string().optional(), spaceId: z.string().optional(), folderId: z.string().nullable().optional(),
})
const diaryAppendItem = z.object({ entryId: z.string(), contentMarkdown: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional() })

export const diaryToolShape = {
  action: z.enum(["list", "read", "ensure_daily", "create", "update", "append", "delete", "list_folders", "create_folder", "life_overview", "on_this_day", "create_many", "append_many"]),
  entryId: z.string().optional().describe("Diary entry id (read, update, append, delete)"),
  folderId: z.string().nullable().optional().describe("Folder id (list filter; create/update location)"),
  spaceId: z.string().optional().describe("Space id (list filter; create/update)"),
  // i18n-ignore: tool text read by the AI model, not shown to the user
  search: z.string().optional().describe("Words to find in title or text (list): any case, word endings folded, a date like «23.11», «21 ноября» or «вчера» also finds pages made or changed that day"),
  from: z.string().optional().describe("First day YYYY-MM-DD in the owner's zone (list: pages created or changed from this day)"),
  to: z.string().optional().describe("Last day YYYY-MM-DD, inclusive (list)"),
  sort: z.enum(["created", "updated"]).optional().describe("List order, newest first (default updated); pinned pages do not jump ahead"),
  latest: z.boolean().optional().describe("list: only the newest entry (by creation), across all spaces unless spaceId is set"),
  limit: z.number().int().nonnegative().optional(),
  offset: z.number().int().nonnegative().optional(),
  includeHidden: z.boolean().optional(),
  date: z.string().optional().describe("YYYY-MM-DD in the owner's zone (ensure_daily: the day, today when omitted; list: only that day)"),
  title: z.string().optional().describe("Entry title (create, update)"),
  contentMarkdown: z.string().optional().describe("Markdown body (create, append, update)"),
  content: z.string().optional().describe("Plain-text body (ensure_daily, update)"),
  contentHtml: z.string().optional().describe("HTML body (update)"),
  expectedRevision: z.number().int().nonnegative().optional().describe("Revision from read (update, append, delete)"),
  mood: z.number().optional().describe("Mood 1-5"),
  moodEnergy: z.number().optional(),
  moodStress: z.number().optional(),
  name: z.string().optional().describe("Folder name (create_folder)"),
  parentId: z.string().nullable().optional().describe("Parent folder id (create_folder)"),
  days: z.number().optional().describe("Lookback days (life_overview, default 30)"),
  entries: z.array(diaryBatchEntry).optional().describe("create_many: entries to create (max 50)"),
  items: z.array(diaryAppendItem).optional().describe("append_many: appends (max 50)"),
}

export const handleDiaryTool = guarded(diaryToolShape, (args) => {
  const ai = { actor: "ai" as const, expectedRevision: args.expectedRevision }
  switch (args.action) {
    case "list":
      // Agent lists are never pinned-first: the newest by `sort` (updated unless asked), with a snippet instead of the whole page.
      return ok(diaryLife.listDiaryEntries({
        folderId: args.folderId ?? null, search: args.search, limit: args.limit ?? (args.latest ? 1 : 50), offset: args.offset ?? 0,
        spaceId: args.spaceId, includeHidden: args.includeHidden === true || Boolean(args.search || args.latest || args.date || args.from || args.to),
        from: args.from, to: args.to, date: args.date, sort: args.sort ?? (args.latest ? "created" : "updated"), latest: args.latest,
        timeZone: searchTimeZone(), omitContent: true,
      }))
    case "read": {
      const entry = diaryLife.getDiaryEntry(args.entryId ?? "")
      return entry ? ok(entry) : fail("Entry not found")
    }
    case "ensure_daily":
      return ok(diaryLife.ensureDailyEntry(args.date ? new Date(`${args.date}T12:00:00Z`) : new Date(), {
        actor: "ai", ymd: args.date, content: args.content, mood: args.mood ?? null, moodEnergy: args.moodEnergy ?? null, moodStress: args.moodStress ?? null,
      }))
    case "create":
      return ok(diaryLife.createDiaryEntry({
        title: args.title ?? "Untitled", contentMarkdown: args.contentMarkdown ?? "", spaceId: args.spaceId, folderId: args.folderId ?? null,
        mood: args.mood ?? null, moodEnergy: args.moodEnergy ?? null, moodStress: args.moodStress ?? null,
      }))
    case "update":
      return ok(diaryLife.updateDiaryEntry({
        id: args.entryId ?? "", ...ai, contentMarkdown: args.contentMarkdown, spaceId: args.spaceId, title: args.title,
        content: args.content, contentHtml: args.contentHtml, folderId: args.folderId,
        mood: args.mood, moodEnergy: args.moodEnergy, moodStress: args.moodStress,
      }))
    case "append": return ok(diaryLife.appendDiaryEntry(args.entryId ?? "", args.contentMarkdown ?? "", ai))
    case "delete": return ok(diaryLife.deleteDiaryEntry(args.entryId ?? "", ai))
    case "list_folders": return ok(diaryLife.listDiaryFolders())
    case "create_folder": return ok(diaryLife.createDiaryFolder({ name: args.name ?? "Folder", parentId: args.parentId ?? null }))
    case "life_overview": return ok(diaryLife.lifeOverview(args.days ?? 30))
    case "on_this_day": return ok(diaryLife.onThisDay())
    case "create_many":
      return batch(args.entries, (entry) => diaryLife.createDiaryEntry({
        title: entry.title ?? "Untitled", contentMarkdown: entry.contentMarkdown ?? "", spaceId: entry.spaceId, folderId: entry.folderId ?? null,
      }), "entry")
    case "append_many":
      return batch(args.items, (item) => diaryLife.appendDiaryEntry(item.entryId, item.contentMarkdown ?? "", { actor: "ai", expectedRevision: item.expectedRevision }), "entry")
  }
})

export const DIARY_TOOL: LifeToolDefinition<typeof diaryToolShape> = {
  name: "diary",
  // i18n-ignore: tool text read by the AI model, not shown to the user
  description: "Read and write diary entries (all of them live in Gora spaces: «Дневник» is spaceId diary-default, «Заметки» notes-default). list (folderId, spaceId, search, from/to/date YYYY-MM-DD, sort created|updated, latest:true for «последняя запись», limit, offset) returns newest first with a snippet, never pinned-first; if nothing fits, search other spaces or use memory_graph.recall. read (entryId), ensure_daily (date, content, mood), create (title, contentMarkdown, spaceId, folderId, mood), update/append (entryId, contentMarkdown, expectedRevision), delete, list_folders, create_folder (name), life_overview (days), on_this_day, create_many (entries), append_many (items).",
  shape: diaryToolShape,
  handler: handleDiaryTool,
}

// ── goals ───────────────────────────────────────────────────────────────────

const goalStatusSchema = z.enum(["active", "paused", "done", "cancelled"])

export const goalsToolShape = {
  action: z.enum(["list", "search", "create", "update", "set_status", "link_habit", "unlink_habit"]),
  goalId: z.string().optional().describe("Goal id (update, set_status, link_habit)"),
  goalTitle: z.string().optional().describe("Goal title, exact or partial (link_habit, when goalId is unknown)"),
  habitId: z.string().optional().describe("Habit id (link_habit, unlink_habit)"),
  habitName: z.string().optional().describe("Habit name, exact or partial (link_habit, unlink_habit, when habitId is unknown)"),
  status: goalStatusSchema.optional().describe("Goal status: list filter, create, update, set_status"),
  query: z.string().optional().describe("Title/description search (search)"),
  limit: z.number().int().positive().optional(),
  title: z.string().optional().describe("Goal title (create, update)"),
  description: z.string().nullable().optional(),
  targetValue: z.number().nullable().optional(),
  currentValue: z.number().optional(),
  unit: z.string().nullable().optional(),
  deadline: z.union([z.number(), z.string()]).nullable().optional().describe("Unix ms or ISO date; null clears"),
  color: z.string().nullable().optional(),
}

function parseDeadline(value: number | string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === "") return null
  return new Date(value)
}

export const handleGoalsTool = guarded(goalsToolShape, (args) => {
  const db = getDatabase()
  switch (args.action) {
    case "list": return ok(goalsLife.listGoals(args.status ? { status: args.status } : {}))
    case "search": {
      const q = (args.query ?? "").trim()
      if (!q) return ok([])
      const pattern = `%${q.replace(/%/g, "").replace(/_/g, "")}%`
      return ok(db.select().from(goals)
        .where(and(isNull(goals.deletedAt), or(like(goals.title, pattern), like(goals.description, pattern)))!)
        .orderBy(desc(goals.updatedAt)).limit(args.limit ?? 30).all())
    }
    case "create": {
      const title = (args.title ?? "").trim()
      if (!title) return fail("title required")
      const row = db.insert(goals).values({
        title, description: args.description ?? null, targetValue: args.targetValue ?? null, currentValue: args.currentValue ?? 0,
        unit: args.unit ?? null, deadline: parseDeadline(args.deadline) ?? null, status: args.status ?? "active", color: args.color ?? null,
      }).returning().get()
      broadcastLifeChanged("goals", "create")
      return ok(row)
    }
    case "update": {
      if (!args.goalId) return fail("goalId required")
      const patch: Record<string, unknown> = { updatedAt: new Date() }
      if (args.title !== undefined) patch.title = args.title
      if (args.description !== undefined) patch.description = args.description
      if (args.targetValue !== undefined) patch.targetValue = args.targetValue
      if (args.currentValue !== undefined) patch.currentValue = args.currentValue
      if (args.unit !== undefined) patch.unit = args.unit
      if (args.deadline !== undefined) patch.deadline = parseDeadline(args.deadline)
      if (args.status !== undefined) patch.status = args.status
      if (args.color !== undefined) patch.color = args.color
      const row = db.update(goals).set(patch).where(eq(goals.id, args.goalId)).returning().get()
      if (!row) return fail("Goal not found")
      broadcastLifeChanged("goals", "update")
      return ok(row)
    }
    case "link_habit":
    case "unlink_habit": {
      // «привяжи привычку к цели»: by ids or by (partial) names; unlink → «Просто привычки».
      const habitQuery = (args.habitName ?? "").trim().toLowerCase()
      const habitRows = habitsLife.listHabits({ type: "good", activeOnly: false })
      const habit = args.habitId
        ? habitRows.find((h) => h.id === args.habitId)
        : habitRows.find((h) => h.name.toLowerCase() === habitQuery) ?? habitRows.find((h) => habitQuery && h.name.toLowerCase().includes(habitQuery))
      // i18n-ignore: tool result read by the AI model, not shown to the user
      if (!habit) return fail(`Привычка не найдена. Есть: ${habitRows.map((h) => h.name).join(", ") || "нет привычек"}`)
      if (args.action === "unlink_habit" || args.goalId === "none") {
        goalsLife.linkHabit(habit.id, null)
        broadcastLifeChanged("goals", "update")
        return ok({ habit: habit.name, goal: null })
      }
      const goalQuery = (args.goalTitle ?? "").trim().toLowerCase()
      const goalRows = goalsLife.listGoals()
      const goal = args.goalId
        ? goalRows.find((g) => g.id === args.goalId)
        : goalRows.find((g) => g.title.toLowerCase() === goalQuery) ?? goalRows.find((g) => goalQuery && g.title.toLowerCase().includes(goalQuery))
      // i18n-ignore: tool result read by the AI model, not shown to the user
      if (!goal) return fail(`Цель не найдена. Есть: ${goalRows.map((g) => g.title).join(", ") || "нет целей"}`)
      goalsLife.linkHabit(habit.id, goal.id)
      broadcastLifeChanged("goals", "update")
      return ok({ habit: habit.name, goal: goal.title })
    }
    case "set_status": {
      if (!args.goalId) return fail("goalId required")
      if (!args.status) return fail("status must be active|paused|done|cancelled")
      const row = db.update(goals).set({ status: args.status, updatedAt: new Date() }).where(eq(goals.id, args.goalId)).returning().get()
      if (!row) return fail("Goal not found")
      broadcastLifeChanged("goals", "set_status")
      return ok(row)
    }
  }
})

export const GOALS_TOOL: LifeToolDefinition<typeof goalsToolShape> = {
  name: "goals",
  description: "Personal goals: list (status), search (query), create (title, description, targetValue, unit, deadline), update (goalId + fields), set_status (goalId, status active|paused|done|cancelled), link_habit (habitId or habitName + goalId or goalTitle — a habit belongs to one goal; linking moves it), unlink_habit (habitId or habitName).",
  shape: goalsToolShape,
  handler: handleGoalsTool,
}

// ── habits ──────────────────────────────────────────────────────────────────

export const habitsToolShape = {
  action: z.enum(["list", "create", "log_completion", "undo", "log_relapse", "get_status", "delete", "log_many"]),
  habitId: z.string().optional().describe("Habit id (log_completion, undo, log_relapse, delete)"),
  type: z.enum(["good", "bad"]).optional().describe("Habit type (list filter; create, default good)"),
  name: z.string().optional().describe("Habit name (create)"),
  frequency: z.string().optional().describe("Frequency (create, default daily)"),
  goalDays: z.number().optional(),
  targetPerPeriod: z.number().optional(),
  date: z.string().optional().describe("YYYY-MM-DD (log_completion, undo; today when omitted)"),
  value: z.number().optional().describe("Completion value (log_completion, default 1)"),
  notes: z.string().optional().describe("Relapse note (log_relapse)"),
  trigger: z.string().optional().describe("Relapse trigger (log_relapse)"),
  days: z.number().optional().describe("Lookback days (get_status, default 7)"),
  logs: z.array(z.object({ habitId: z.string().optional(), date: z.string().optional(), value: z.number().optional() })).optional().describe("log_many: completions (max 50)"),
}

export const handleHabitsTool = guarded(habitsToolShape, (args) => {
  switch (args.action) {
    case "list": return ok(habitsLife.listHabits({ type: args.type }))
    case "create":
      return ok(habitsLife.createHabit({
        name: args.name ?? "Habit", type: args.type ?? "good", frequency: args.frequency ?? "daily",
        goalDays: args.goalDays ?? null, targetPerPeriod: args.targetPerPeriod ?? 1,
      }))
    case "log_completion": return ok(habitsLife.logCompletion(args.habitId ?? "", args.date, args.value ?? 1))
    case "undo": return ok(habitsLife.undoCompletion(args.habitId ?? "", args.date))
    case "log_relapse": return ok(habitsLife.logRelapse({ habitId: args.habitId ?? "", note: args.notes, trigger: args.trigger }))
    case "get_status": return ok({ good: habitsLife.getGoodStatus(args.days ?? 7), bad: habitsLife.getBadStats(), dueToday: habitsLife.habitsDueToday() })
    case "delete": return ok(habitsLife.deleteHabit(args.habitId ?? ""))
    case "log_many": return batch(args.logs, (log) => habitsLife.logCompletion(log.habitId ?? "", log.date, log.value ?? 1), "result")
  }
})

export const HABITS_TOOL: LifeToolDefinition<typeof habitsToolShape> = {
  name: "habits",
  description: "Manage habits and logging: list (type), create (name, type good|bad, frequency, goalDays, targetPerPeriod), log_completion (habitId, date YYYY-MM-DD, value), undo (habitId, date — removes that day's completion), log_relapse (habitId, notes, trigger), get_status (days), delete (habitId), log_many (logs).",
  shape: habitsToolShape,
  handler: handleHabitsTool,
}

// ── memory_graph ────────────────────────────────────────────────────────────

export const memoryGraphToolShape = {
  action: z.enum(["search", "recall", "get", "list", "upsert", "link", "link_many", "neighborhood", "delete_node"]),
  // i18n-ignore: tool text read by the AI model, not shown to the user
  query: z.string().optional().describe("Search text (search, recall): words in any order, any case, word endings folded; a date («23.11», «21 ноября», «вчера») also finds what was made that day"),
  from: z.string().optional().describe("First day YYYY-MM-DD in the owner's zone (recall)"),
  to: z.string().optional().describe("Last day YYYY-MM-DD, inclusive (recall)"),
  sources: z.array(z.enum(["diary", "memory", "person_board", "dossier", "interaction"])).optional().describe("Limit recall to these places"),
  limit: z.number().optional(),
  nodeId: z.string().optional().describe("Node id (get, upsert to update, neighborhood, delete_node)"),
  kind: z.string().optional().describe("Node kind (list filter; upsert, default fact)"),
  title: z.string().optional().describe("Node title (upsert)"),
  content: z.string().optional().describe("Node content (upsert)"),
  summary: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  meta: z.record(z.unknown()).optional(),
  importance: z.number().optional(),
  modeId: z.string().optional(),
  fromNodeId: z.string().optional().describe("Edge source (link)"),
  toNodeId: z.string().optional().describe("Edge target (link)"),
  relation: z.string().optional().describe("Edge relation: related|parent_of|… (link, default related)"),
  weight: z.number().optional(),
  note: z.string().nullable().optional(),
  depth: z.number().optional().describe("Hops (neighborhood, default 1)"),
  edges: z.array(z.object({ fromNodeId: z.string().optional(), toNodeId: z.string().optional(), relation: z.string().optional() })).optional().describe("link_many: edges (max 50)"),
}

export const handleMemoryGraphTool = guarded(memoryGraphToolShape, (args) => {
  switch (args.action) {
    case "search": return ok(memoryGraph.searchNodes({ query: args.query ?? "", limit: args.limit ?? 20, timeZone: searchTimeZone() }))
    case "recall": return ok(recall({ query: args.query, from: args.from, to: args.to, limit: args.limit ?? 20, sources: args.sources, timeZone: searchTimeZone() }))
    case "get": {
      const node = memoryGraph.getNode(args.nodeId ?? "")
      return node ? ok(node) : fail("Node not found")
    }
    case "list": return ok(memoryGraph.list({ kind: args.kind, limit: args.limit ?? 100 }))
    case "upsert":
      // Private projects stay out of the shared second brain.
      if (metaNamesPrivate(args.meta)) return fail("Node not saved: it refers to a private project")
      return ok(memoryGraph.upsertNode({
        id: args.nodeId, kind: args.kind ?? "fact", title: args.title ?? "Untitled", content: args.content ?? "", summary: args.summary ?? null,
        tags: args.tags, meta: args.meta, importance: args.importance, modeId: args.modeId ?? null,
      }))
    case "link":
      return ok(memoryGraph.link({ fromNodeId: args.fromNodeId ?? "", toNodeId: args.toNodeId ?? "", relation: args.relation ?? "related", weight: args.weight ?? 1, note: args.note ?? null }))
    case "link_many":
      return batch(args.edges, (edge) => memoryGraph.link({ fromNodeId: edge.fromNodeId ?? "", toNodeId: edge.toNodeId ?? "", relation: edge.relation ?? "related" }), "edge")
    case "neighborhood": return ok(memoryGraph.neighborhood(args.nodeId ?? "", args.depth ?? 1))
    case "delete_node": return ok(memoryGraph.deleteNode(args.nodeId ?? ""))
  }
})

export const MEMORY_GRAPH_TOOL: LifeToolDefinition<typeof memoryGraphToolShape> = {
  name: "memory_graph",
  // i18n-ignore: tool text read by the AI model, not shown to the user
  description: "Second brain knowledge graph: search (query, limit; ranked, automatic «memory» echoes last), recall (query and/or from/to days, sources, limit: ONE search over diary and space pages in every space, memory nodes, person board, dossiers and interactions; each hit has source, id, date, snippet and where to open it — use it first for «найди запись/что я писал про …/от 21 числа»), get (nodeId), list (kind, limit), upsert (nodeId to update; kind, title, content, summary, tags, importance), link (fromNodeId, toNodeId, relation, weight, note), link_many (edges), neighborhood (nodeId, depth), delete_node (nodeId).",
  shape: memoryGraphToolShape,
  handler: handleMemoryGraphTool,
}

// ── evo_memory ──────────────────────────────────────────────────────────────

export const evoMemoryToolShape = {
  action: z.enum(["search", "synthesize", "record"]),
  query: z.string().optional().describe("Search text (search, synthesize)"),
  limit: z.number().optional(),
  task: z.string().optional().describe("What was attempted (record)"),
  contextSummary: z.string().optional(),
  strategy: z.string().optional(),
  lesson: z.string().optional(),
  outcome: z.string().optional().describe("Outcome (record, default partial)"),
  tags: z.array(z.string()).optional(),
  modeId: z.string().optional(),
  sourceChatId: z.string().optional(),
}

export const handleEvoMemoryTool = guarded(evoMemoryToolShape, (args) => {
  switch (args.action) {
    case "search": return ok(evoMemory.searchExperiences(args.query ?? "", args.limit ?? 8))
    case "synthesize": return ok({ block: evoMemory.synthesizeContextBlock(args.query ?? "") })
    case "record":
      if (args.sourceChatId && isPrivateChat(args.sourceChatId)) return fail("Experience not recorded: it comes from a private project")
      return ok(evoMemory.recordExperience({
        task: args.task ?? "", contextSummary: args.contextSummary, strategy: args.strategy, lesson: args.lesson,
        outcome: args.outcome ?? "partial", tags: args.tags, modeId: args.modeId ?? null, sourceChatId: args.sourceChatId ?? null,
      }))
  }
})

export const EVO_MEMORY_TOOL: LifeToolDefinition<typeof evoMemoryToolShape> = {
  name: "evo_memory",
  description: "Search/record agent experiences (Evo-Memory lessons): search (query, limit), synthesize (query), record (task, contextSummary, strategy, lesson, outcome, tags).",
  shape: evoMemoryToolShape,
  handler: handleEvoMemoryTool,
}

// ── agents (personality modes) ──────────────────────────────────────────────

export const agentsToolShape = {
  action: z.enum(["list", "ask", "discuss"]),
  modeId: z.string().optional().describe("Mode to ask (ask; the active mode when omitted)"),
  question: z.string().optional().describe("The question (ask, discuss)"),
  history: z.array(z.object({ role: z.string(), content: z.string() })).optional().describe("Prior turns (ask)"),
  rounds: z.number().optional().describe("Council rounds 1-2 (discuss)"),
}

export const handleAgentsTool = guarded(agentsToolShape, async (args) => {
  chatModes.ensureSchema()
  try {
    switch (args.action) {
      case "list": return ok({ modes: chatModes.list(), active: chatModes.getActive() })
      case "ask": {
        const mode = args.modeId ? chatModes.get(args.modeId) : chatModes.getActive()
        if (!mode) return fail("Mode not found")
        const question = args.question ?? ""
        if (!question.trim()) return fail("question required")
        const history = (args.history ?? [])
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }))
        const answer = await oneShotLlm({
          system: `You are the "${mode.name}" personality in Gora Hub.\n${mode.systemPrompt}\nNo tools. Answer directly.`,
          user: question,
          history,
        })
        return ok({ mode: { id: mode.id, name: mode.name }, answer })
      }
      case "discuss": {
        const question = args.question ?? ""
        if (!question.trim()) return fail("question required")
        const modes = chatModes.list().slice(0, 4)
        const rounds = Math.min(2, Math.max(1, args.rounds ?? 1))
        const transcript: Array<{ modeId: string; name: string; text: string }> = []
        for (let r = 0; r < rounds; r++) {
          for (const mode of modes) {
            const prior = transcript.slice(-4).map((t) => `${t.name}: ${t.text}`).join("\n")
            const text = await oneShotLlm({
              system: `You are "${mode.name}" in a short round-robin council.\n${mode.systemPrompt}\nBe concise (≤120 words). No tools.`,
              user: prior ? `Topic: ${question}\n\nPrior turns:\n${prior}\n\nYour turn.` : `Topic: ${question}\n\nYour opening take.`,
            })
            transcript.push({ modeId: mode.id, name: mode.name, text })
          }
        }
        return ok({ transcript })
      }
    }
  } catch (error) {
    // i18n-ignore: tool result read by the AI model, not shown to the user
    if (error instanceof LlmUnavailableError) return fail(`Модель недоступна: ${error.message}`)
    throw error
  }
})

export const AGENTS_TOOL: LifeToolDefinition<typeof agentsToolShape> = {
  name: "agents",
  description: "Conversational personality modes (not working agents): list; ask (modeId, question, history); discuss (question, rounds) round-robin across modes.",
  shape: agentsToolShape,
  handler: handleAgentsTool,
}

// ── people ──────────────────────────────────────────────────────────────────

export const peopleToolShape = {
  action: z.enum(["list", "ensure", "update_dossier", "update_profile", "link_create", "link_delete", "links", "log_interaction", "add_board_item", "dossier", "entity_link_create", "entity_link_delete", "entity_links"]),
  personId: z.string().optional().describe("Person id (update_dossier, update_profile, links, log_interaction, add_board_item, dossier, entity_link_create, entity_links)"),
  name: z.string().optional().describe("Person name (ensure)"),
  relationship: relationshipSchema.optional().describe("self|romantic|ex|family|friend|work|other (ensure, update_dossier)"),
  notes: z.string().optional().describe("Dossier notes (ensure, update_dossier replaces)"),
  appendNote: z.string().optional().describe("A dated note added to the person's board (update_dossier)"),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  importance: z.number().optional(),
  profile: z.record(z.unknown()).optional().describe("Structured dossier profile patch: phones/emails/socials/addresses/birthday/work/geography (ensure, update_dossier, update_profile)"),
  birthday: z.string().optional(),
  geography: z.string().optional(),
  livingSituation: z.string().optional(),
  education: z.string().optional(),
  bio: z.string().optional(),
  workTitle: z.string().optional(),
  company: z.string().optional(),
  telegram: z.string().optional(),
  fact: z.string().optional().describe("A fact to pin on the person's board (update_dossier)"),
  fromPersonId: z.string().optional().describe("Link source person (link_create)"),
  toPersonId: z.string().optional().describe("Link target: person id or name (link_create)"),
  relation: z.string().optional().describe("Person link: parent|child|sibling|partner|ex|friend|colleague|… (link_create, default other)"),
  note: z.string().nullable().optional().describe("Link note (link_create, entity_link_create)"),
  linkId: z.string().optional().describe("Link id (link_delete, entity_link_delete)"),
  type: z.string().optional().describe("Interaction type (log_interaction, default note) or board item type (add_board_item, default note; fact links the memory graph)"),
  summary: z.string().optional().describe("Interaction summary (log_interaction)"),
  happenedAt: z.number().optional().describe("Unix ms (log_interaction, default now)"),
  title: z.string().optional().describe("Board item title (add_board_item)"),
  body: z.string().optional().describe("Board item body (add_board_item)"),
  linkMemory: z.boolean().optional().describe("Force a memory-graph fact for the board item"),
  kind: z.enum(PERSON_ENTITY_KINDS as unknown as [string, ...string[]]).optional().describe("Entity kind project|chat|document|file (entity_link_create)"),
  targetId: z.string().optional().describe("project/chat/document id or a drive path (library/…) for files (entity_link_create)"),
  targetName: z.string().optional().describe("Project name instead of targetId (entity_link_create, projects only)"),
}

export const handlePeopleTool = guarded(peopleToolShape, (args) => {
  const db = getDatabase()
  const profilePatch = args.profile as Partial<PersonProfile> | undefined
  switch (args.action) {
    case "list": return ok(db.select().from(people).all())
    case "ensure": {
      const name = (args.name ?? "").trim()
      if (!name) return fail("name required")
      let person = peopleDossier.findPersonByName(name)
      let created = false
      if (!person) {
        person = db.insert(people).values({
          name, relationship: normalizeRelationship(args.relationship), notes: args.notes ?? "",
          email: args.email ?? undefined, phone: args.phone ?? undefined,
        }).returning().get()
        created = true
      }
      const node = peopleDossier.ensurePersonNode(person.id)
      if (profilePatch) {
        peopleDossier.updatePersonProfile(person.id, profilePatch)
        person = peopleDossier.getPerson(person.id) ?? person
      }
      if (created) {
        const profileBody = [person.relationship ? tm("srvLife.mcp.relation", { value: person.relationship }) : "", person.notes?.trim() || ""].filter(Boolean).join("\n")
        peopleDossier.createBoardItem({ personId: person.id, type: "note", title: tm("srvLife.mcp.profileTitle"), body: profileBody || tm("srvLife.mcp.intro", { name }) })
      }
      broadcastLifeChanged("people", "ensure")
      return ok({ person: peopleDossier.decodePerson(person), node, created })
    }
    case "update_dossier": {
      const id = args.personId ?? ""
      const patch: Record<string, unknown> = { updatedAt: new Date() }
      if (args.notes !== undefined) patch.notes = args.notes
      if (args.relationship !== undefined) patch.relationship = normalizeRelationship(args.relationship)
      if (args.importance !== undefined) patch.importance = args.importance
      if (args.email !== undefined) patch.email = args.email
      if (args.phone !== undefined) patch.phone = args.phone
      // An append is a dated board item (searchable by its day), not a line glued onto the notes.
      const appended = args.appendNote?.trim() && db.select({ id: people.id }).from(people).where(eq(people.id, id)).get()
        ? peopleDossier.createBoardItem({ personId: id, type: "note", title: args.appendNote.trim().replace(/\s+/g, " ").slice(0, 60), body: args.appendNote.trim() })
        : null
      let person = db.update(people).set(patch).where(eq(people.id, id)).returning().get()
      if (!person) return fail("Person not found")
      if (appended) broadcastLifeChanged("people", "board")
      if (profilePatch) {
        const decoded = peopleDossier.updatePersonProfile(id, profilePatch)
        if (decoded) person = peopleDossier.getPerson(id) ?? person
      }
      // Convenience field patches into the profile.
      const convenience: Partial<PersonProfile> = {}
      if (args.birthday !== undefined) convenience.birthday = args.birthday
      if (args.geography !== undefined) convenience.geography = args.geography
      if (args.livingSituation !== undefined) convenience.livingSituation = args.livingSituation
      if (args.education !== undefined) convenience.education = args.education
      if (args.bio !== undefined) convenience.bio = args.bio
      if (args.workTitle !== undefined || args.company !== undefined) convenience.work = { title: args.workTitle, company: args.company }
      if (args.telegram?.trim()) convenience.socials = [{ network: "telegram", handle: args.telegram.startsWith("@") ? args.telegram : `@${args.telegram}` }]
      if (Object.keys(convenience).length > 0) {
        peopleDossier.updatePersonProfile(id, convenience)
        person = peopleDossier.getPerson(id) ?? person
      }
      const node = peopleDossier.ensurePersonNode(person.id)
      if (args.fact?.trim()) peopleDossier.createFactOnPersonBoard({ personId: person.id, title: args.fact.slice(0, 40), body: args.fact, importance: 3 })
      broadcastLifeChanged("people", "update")
      return ok({ person: peopleDossier.decodePerson(person), node })
    }
    case "update_profile": {
      if (!args.personId) return fail("personId required")
      const decoded = peopleDossier.updatePersonProfile(args.personId, profilePatch ?? {})
      if (!decoded) return fail("Person not found")
      broadcastLifeChanged("people", "profile")
      return ok(decoded)
    }
    case "link_create": {
      const fromPersonId = args.fromPersonId ?? ""
      const toPersonId = args.toPersonId ?? ""
      if (!fromPersonId || !toPersonId) return fail("fromPersonId and toPersonId required")
      // Resolve the target by name when it is not an id.
      let toId = toPersonId
      if (!peopleDossier.getPerson(toPersonId)) {
        const byName = peopleDossier.findPersonByName(toPersonId)
        if (!byName) return fail("Target person not found")
        toId = byName.id
      }
      const link = peopleDossier.createPersonLink({ fromPersonId, toPersonId: toId, relation: args.relation ?? "other", note: args.note ?? null })
      broadcastLifeChanged("people", "link")
      broadcastLifeChanged("memory", "link")
      return ok(link)
    }
    case "link_delete": {
      if (!args.linkId) return fail("linkId required")
      peopleDossier.deletePersonLink(args.linkId)
      broadcastLifeChanged("people", "link")
      return ok({ success: true })
    }
    case "links": {
      if (!args.personId) return fail("personId required")
      return ok(peopleDossier.listPersonLinks(args.personId))
    }
    case "log_interaction": {
      const personId = args.personId ?? ""
      const row = db.insert(personInteractions).values({
        personId, type: args.type ?? "note", summary: args.summary ?? "", happenedAt: args.happenedAt !== undefined ? new Date(args.happenedAt) : new Date(),
      }).returning().get()
      db.update(people).set({ lastContactAt: new Date(), updatedAt: new Date() }).where(eq(people.id, personId)).run()
      broadcastLifeChanged("people", "interaction")
      return ok(row)
    }
    case "add_board_item": {
      if (!args.personId) return fail("personId required")
      const type = args.type ?? "note"
      const title = args.title ?? "Board item"
      const body = args.body ?? ""
      const substantial = type === "fact" || body.trim().length >= 15 || Boolean(args.linkMemory)
      if (substantial) {
        const linked = peopleDossier.createFactOnPersonBoard({ personId: args.personId, title: title.slice(0, 40), body, importance: args.importance ?? 3 })
        broadcastLifeChanged("people", "board")
        broadcastLifeChanged("memory", "fact")
        return ok(linked)
      }
      const card = peopleDossier.createBoardItem({ personId: args.personId, type, title, body })
      broadcastLifeChanged("people", "board")
      return ok(card)
    }
    case "dossier": {
      const personId = args.personId ?? ""
      return ok({ ...peopleDossier.listDossier(personId), entityLinks: getPersonEntities().listLinks(personId, AGENT_VIEWER) })
    }
    case "entity_link_create": {
      // Link a person to a project, chat, document (space page) or drive file.
      if (!args.personId) return fail("personId required")
      if (!args.kind) return fail("kind must be project|chat|document|file")
      let targetId = (args.targetId ?? "").trim()
      if (!targetId && args.kind === "project" && args.targetName) {
        const project = db.select({ id: projects.id }).from(projects).where(eq(projects.name, args.targetName.trim())).get()
        if (!project || isPrivateProject(project.id)) return fail(`Project not found: ${args.targetName}`)
        targetId = project.id
      }
      if (!targetId) return fail("targetId required (project/chat/document id or a drive path library/… for files)")
      const link = getPersonEntities().createLink({ personId: args.personId, kind: args.kind as (typeof PERSON_ENTITY_KINDS)[number], targetId, note: args.note ?? undefined }, AGENT_VIEWER)
      broadcastLifeChanged("people", "entity-link")
      return ok(link)
    }
    case "entity_link_delete": {
      if (!args.linkId) return fail("linkId required")
      const result = getPersonEntities().deleteLink(args.linkId)
      broadcastLifeChanged("people", "entity-link")
      return ok(result)
    }
    case "entity_links": {
      if (!args.personId) return fail("personId required")
      return ok(getPersonEntities().listLinks(args.personId, AGENT_VIEWER))
    }
  }
})

export const PEOPLE_TOOL: LifeToolDefinition<typeof peopleToolShape> = {
  name: "people",
  description: "People dossiers: list; ensure (name, relationship, notes, profile); update_dossier (personId + notes/appendNote/relationship/email/phone/importance, profile, birthday/geography/livingSituation/education/bio/workTitle/company/telegram, fact); update_profile (personId, profile); link_create (fromPersonId, toPersonId id or exact name, relation parent|child|sibling|partner|ex|friend|colleague|…, note); link_delete (linkId); links (personId); log_interaction (personId, type, summary, happenedAt); add_board_item (personId, type, title, body); dossier (personId); entity_link_create (personId, kind project|chat|document|file, targetId or targetName for projects, note); entity_link_delete (linkId); entity_links (personId).",
  shape: peopleToolShape,
  handler: handlePeopleTool,
}

/** The eight life tools in their hub order. */
export const LIFE_TOOLS: LifeToolDefinition[] = [DIARY_TOOL, HABITS_TOOL, GOALS_TOOL, MEMORY_GRAPH_TOOL, EVO_MEMORY_TOOL, AGENTS_TOOL, PEOPLE_TOOL]
