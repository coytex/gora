import { and, desc, eq, like, or } from "drizzle-orm"
import { getDatabase, getSqlite } from "../db"
import { agentExperiences, type AgentExperience } from "../db/schema"
import * as memoryGraph from "./memory-graph"

export type ExperienceOutcome = "success" | "fail" | "partial"

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === "string")
      : []
  } catch {
    return []
  }
}

export function decodeExperience(row: AgentExperience) {
  return { ...row, tags: parseTags(row.tags) }
}

function syncFts(row: AgentExperience) {
  try {
    const sqlite = getSqlite()
    sqlite
      .prepare("DELETE FROM agent_experiences_fts WHERE experience_id = ?")
      .run(row.id)
    sqlite
      .prepare(
        `INSERT INTO agent_experiences_fts(experience_id, task, context_summary, strategy, tags)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.task, row.contextSummary, row.strategy, row.tags)
  } catch {
    // FTS may be unavailable mid-migration
  }
}

function deleteFts(id: string) {
  try {
    getSqlite()
      .prepare("DELETE FROM agent_experiences_fts WHERE experience_id = ?")
      .run(id)
  } catch {
    // ignore
  }
}

function tokenize(query: string): string[] {
  return query
    .toLowerCase()
    // i18n-ignore: regex over Russian user input
    .split(/[^a-z0-9а-яё_+-]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 12)
}

export function recordExperience(input: {
  task: string
  contextSummary?: string
  strategy?: string
  lesson?: string
  outcome?: ExperienceOutcome | string
  tags?: string[]
  modeId?: string | null
  sourceChatId?: string | null
}) {
  const db = getDatabase()
  const strategy = (input.strategy ?? input.lesson ?? "").trim()
  const row = db
    .insert(agentExperiences)
    .values({
      task: input.task.trim(),
      contextSummary: (input.contextSummary ?? "").trim(),
      strategy,
      outcome: input.outcome ?? "partial",
      tags: JSON.stringify(input.tags ?? []),
      modeId: input.modeId ?? null,
      sourceChatId: input.sourceChatId ?? null,
    })
    .returning()
    .get()
  syncFts(row)
  return decodeExperience(row)
}

export function searchExperiences(
  queryOrInput: string | {
    query: string
    modeId?: string | null
    outcome?: string
    limit?: number
  },
  limitArg?: number,
) {
  const input =
    typeof queryOrInput === "string"
      ? { query: queryOrInput, limit: limitArg }
      : queryOrInput
  const db = getDatabase()
  const limit = input.limit ?? 12
  const q = input.query.trim()

  if (q) {
    try {
      const tokens = tokenize(q)
      const ftsQuery = tokens
        .map((t) => `"${t.replace(/"/g, "")}"*`)
        .join(" OR ")
      if (ftsQuery) {
        const sqlite = getSqlite()
        const params: unknown[] = [ftsQuery]
        let sqlText = `SELECT e.*
             FROM agent_experiences_fts f
             JOIN agent_experiences e ON e.id = f.experience_id
             WHERE agent_experiences_fts MATCH ?`
        if (input.modeId) {
          sqlText += ` AND e.mode_id = ?`
          params.push(input.modeId)
        }
        if (input.outcome) {
          sqlText += ` AND e.outcome = ?`
          params.push(input.outcome)
        }
        sqlText += ` ORDER BY e.created_at DESC LIMIT ?`
        params.push(limit)

        const rows = sqlite.prepare(sqlText).all(...params) as Array<
          Record<string, unknown>
        >

        if (rows.length > 0) {
          return rows.map((r) =>
            decodeExperience({
              id: String(r.id),
              task: String(r.task),
              contextSummary: String(r.context_summary ?? ""),
              strategy: String(r.strategy ?? ""),
              outcome: String(r.outcome ?? "partial"),
              tags: String(r.tags ?? "[]"),
              modeId: (r.mode_id as string | null) ?? null,
              sourceChatId: (r.source_chat_id as string | null) ?? null,
              createdAt: r.created_at ? new Date(Number(r.created_at)) : null,
            } as AgentExperience),
          )
        }
      }
    } catch {
      // fall through to LIKE
    }

    const pattern = `%${q.replace(/%/g, "").replace(/_/g, "")}%`
    const conditions = [
      or(
        like(agentExperiences.task, pattern),
        like(agentExperiences.contextSummary, pattern),
        like(agentExperiences.strategy, pattern),
        like(agentExperiences.tags, pattern),
      )!,
    ]
    if (input.modeId) conditions.push(eq(agentExperiences.modeId, input.modeId))
    if (input.outcome)
      conditions.push(eq(agentExperiences.outcome, input.outcome))

    return db
      .select()
      .from(agentExperiences)
      .where(and(...conditions))
      .orderBy(desc(agentExperiences.createdAt))
      .limit(limit)
      .all()
      .map(decodeExperience)
  }

  const conditions = []
  if (input.modeId) conditions.push(eq(agentExperiences.modeId, input.modeId))
  if (input.outcome) conditions.push(eq(agentExperiences.outcome, input.outcome))
  const query = db
    .select()
    .from(agentExperiences)
    .orderBy(desc(agentExperiences.createdAt))
    .limit(limit)
  const rows =
    conditions.length > 0 ? query.where(and(...conditions)).all() : query.all()
  return rows.map(decodeExperience)
}

/**
 * Search → Synthesize: build a compact context block from experiences + memory nodes.
 */
export function synthesizeContextBlock(
  query: string,
  opts?: { modeId?: string | null; limit?: number },
) {
  const limit = opts?.limit ?? 8
  const experiences = searchExperiences({
    query,
    modeId: opts?.modeId,
    limit,
  })
  const nodes = memoryGraph.searchNodes({
    query,
    modeId: opts?.modeId,
    limit,
  })

  if (experiences.length === 0 && nodes.length === 0) {
    return ""
  }

  const lines: string[] = ["## Relevant memory"]

  if (experiences.length > 0) {
    lines.push("", "### Past experiences")
    for (const exp of experiences) {
      const lesson = exp.strategy.trim()
      lines.push(
        `- [${exp.outcome}] ${exp.task}${lesson ? ` — ${lesson}` : ""}`,
      )
      if (exp.contextSummary.trim()) {
        lines.push(`  context: ${exp.contextSummary.trim().slice(0, 240)}`)
      }
    }
  }

  if (nodes.length > 0) {
    lines.push("", "### Memory graph")
    for (const node of nodes) {
      const summary =
        (typeof node.summary === "string" ? node.summary.trim() : "") ||
        (typeof node.content === "string"
          ? node.content.trim().slice(0, 180)
          : "")
      lines.push(
        `- (${node.kind}) ${node.title}${summary ? `: ${summary}` : ""}`,
      )
    }
  }

  return lines.join("\n")
}

function inferOutcome(
  userMsg: string,
  assistantMsg: string,
): ExperienceOutcome {
  const blob = `${userMsg}\n${assistantMsg}`.toLowerCase()
  if (
    /\b(failed|error|couldn't|could not|unable|mistake|wrong)\b/.test(blob) ||
    // i18n-ignore: regex over Russian user input
    /ошибк|не смог|не удалось|провал|не получилось/.test(blob)
  ) {
    return "fail"
  }
  const toolWriteConfirmed =
    /\b(saved|recorded|updated|created|logged|wrote|appended)\b/.test(
      assistantMsg.toLowerCase(),
    ) ||
    // i18n-ignore: regex over Russian user input
    /записал|сохранил|обновил|создал|добав(ил|лено)|отметил/.test(
      assistantMsg.toLowerCase(),
    )
  if (
    toolWriteConfirmed ||
    /\b(done|fixed|solved|success|completed|works)\b/.test(blob) ||
    // i18n-ignore: regex over Russian user input
    /готово|успешно|сделано|закрыл/.test(blob)
  ) {
    return "success"
  }
  if (
    /\b(partial|almost|still need|todo|follow.?up)\b/.test(blob) ||
    // i18n-ignore: regex over Russian user input
    /частично|почти|ещё нужно|надо ещё/.test(blob)
  ) {
    return "partial"
  }
  return "partial"
}

/** Skip greetings / empty turns — do not write an experience. */
function shouldSkipExperience(userMsg: string, assistantMsg: string): boolean {
  const u = userMsg.trim()
  if (u.length < 4) return true
  if (
    // i18n-ignore: regex over Russian user input
    /^(привет|здравствуй(те)?|добр(ый|ое|ая)\s+\w+|hello|hi|hey|yo)([\s!.?,…]*)?$/i.test(
      u,
    )
  ) {
    return true
  }
  if (
    // i18n-ignore: regex over Russian user input
    /^(как дела|how are you|what's up|что нового)([\s!.?,…]*)?$/i.test(u) &&
    assistantMsg.trim().length < 280
  ) {
    return true
  }
  return false
}

function extractLesson(userMsg: string, assistantMsg: string): string {
  const lines = assistantMsg
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
  const lessonLine = lines.find((l) =>
    /^(lesson|takeaway|note|strategy|remember)\b/i.test(l),
  )
  if (lessonLine) {
    return lessonLine
      .replace(/^(lesson|takeaway|note|strategy|remember)\s*[:.-]\s*/i, "")
      .slice(0, 400)
  }

  const first = lines[0] ?? ""
  if (first.length > 20) return first.slice(0, 400)

  const userFirst = userMsg.trim().split("\n")[0] ?? ""
  return userFirst.slice(0, 200)
}

type EvolveOpts = {
  modeId?: string | null
  sourceChatId?: string | null
  persistFact?: boolean
}

/**
 * Evolve after a turn: record a lightweight experience and optionally a memory fact.
 * Search → Synthesize → Evolve loop, in-process (no FAISS sidecar).
 * Accepts (userMsg, assistantMsg, opts) or hub-turn object form.
 */
export function evolveAfterTurn(
  userMsgOrInput:
    | string
    | {
        userText: string
        assistantText: string
        modeId?: string | null
        sourceChatId?: string | null
        persistFact?: boolean
      },
  assistantMsg?: string,
  opts?: EvolveOpts,
) {
  let userMsg: string
  let assistant: string
  let options: EvolveOpts | undefined

  if (typeof userMsgOrInput === "object") {
    userMsg = userMsgOrInput.userText
    assistant = userMsgOrInput.assistantText
    options = {
      modeId: userMsgOrInput.modeId,
      sourceChatId: userMsgOrInput.sourceChatId,
      persistFact: userMsgOrInput.persistFact,
    }
  } else {
    userMsg = userMsgOrInput
    assistant = assistantMsg ?? ""
    options = opts
  }

  if (shouldSkipExperience(userMsg, assistant)) {
    return { experience: null, factNode: null, skipped: true as const }
  }

  const task = userMsg.trim().split("\n")[0]?.slice(0, 240) || "chat turn"
  const outcome = inferOutcome(userMsg, assistant)
  const strategy = extractLesson(userMsg, assistant)
  const contextSummary = [
    userMsg.trim().slice(0, 400),
    assistant.trim().slice(0, 400),
  ]
    .filter(Boolean)
    .join("\n---\n")

  const experience = recordExperience({
    task,
    contextSummary,
    strategy,
    outcome,
    modeId: options?.modeId,
    sourceChatId: options?.sourceChatId,
    tags: ["auto", "turn"],
  })

  let factNode: ReturnType<typeof memoryGraph.upsertNode> | null = null
  if (options?.persistFact !== false && strategy.length >= 24) {
    factNode = memoryGraph.upsertNode({
      kind: "memory",
      title: task.slice(0, 120),
      content: strategy,
      summary: strategy.slice(0, 200),
      tags: ["auto", "evo"],
      modeId: options?.modeId ?? null,
      importance: outcome === "success" ? 2 : 1,
      meta: {
        source: "evolveAfterTurn",
        experienceId: experience.id,
        outcome,
      },
    })
  }

  return { experience, factNode, skipped: false as const }
}

export function deleteExperience(id: string) {
  const db = getDatabase()
  deleteFts(id)
  db.delete(agentExperiences).where(eq(agentExperiences.id, id)).run()
  return { success: true }
}

export function listExperiences(input?: {
  modeId?: string | null
  limit?: number
}) {
  return searchExperiences({
    query: "",
    modeId: input?.modeId,
    limit: input?.limit ?? 50,
  })
}

/** Namespace used by hub-turn / mcp-handlers. */
export const evoMemory = {
  searchExperiences,
  synthesizeContextBlock,
  recordExperience,
  evolveAfterTurn,
  listExperiences,
  deleteExperience,
}
