import { and, desc, eq, gte, inArray, like, lte, or, sql } from "drizzle-orm"
import { getDatabase, unicodeLikeSql } from "../db"
import { dayRangeMs, daysRangeMs, parseSearch } from "./search-query"
import { searchTimeZone } from "./zoned-dates"
import {
  memoryEdges,
  memoryNodes,
  type MemoryEdge,
  type MemoryNode,
} from "../db/schema"

export type MemoryNodeKind =
  | "fact"
  | "person"
  | "project"
  | "concept"
  | "memory"
  | "note"
  | "task"
  | "entity"
  | "source"

export type MemoryRelation =
  | "related"
  | "depends_on"
  | "part_of"
  | "contradicts"
  | "supports"
  | "mentions"
  | "derived_from"
  | "same_as"
  | "parent_of"
  | "child_of"

function parseJsonArray(raw: string | null | undefined): string[] {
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

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function decodeMemoryNode(row: MemoryNode) {
  return {
    ...row,
    tags: parseJsonArray(row.tags),
    meta: parseJsonObject(row.meta),
  }
}

export type DecodedMemoryNode = ReturnType<typeof decodeMemoryNode>

export function listNodes(input?: {
  kind?: string
  modeId?: string | null
  limit?: number
}) {
  const db = getDatabase()
  const conditions = []
  if (input?.kind) conditions.push(eq(memoryNodes.kind, input.kind))
  if (input?.modeId !== undefined && input.modeId !== null) {
    conditions.push(eq(memoryNodes.modeId, input.modeId))
  }
  const q = db
    .select()
    .from(memoryNodes)
    .orderBy(desc(memoryNodes.importance), desc(memoryNodes.updatedAt))
    .limit(input?.limit ?? 200)
  const rows =
    conditions.length > 0 ? q.where(and(...conditions)).all() : q.all()
  return rows.map(decodeMemoryNode)
}

export function getNode(id: string) {
  const db = getDatabase()
  const row = db
    .select()
    .from(memoryNodes)
    .where(eq(memoryNodes.id, id))
    .get()
  return row ? decodeMemoryNode(row) : null
}

export function upsertNode(input: {
  id?: string
  modeId?: string | null
  kind?: MemoryNodeKind | string
  title: string
  content?: string
  summary?: string | null
  tags?: string[]
  meta?: Record<string, unknown>
  importance?: number
}) {
  const db = getDatabase()
  const importance = Math.max(0, Math.min(5, input.importance ?? 0))
  const tagsJson = JSON.stringify(input.tags ?? [])
  const metaJson = JSON.stringify(input.meta ?? {})
  const title = input.title.trim()

  if (input.id) {
    const existing = db
      .select()
      .from(memoryNodes)
      .where(eq(memoryNodes.id, input.id))
      .get()
    if (existing) {
      const row = db
        .update(memoryNodes)
        .set({
          modeId: input.modeId !== undefined ? input.modeId : existing.modeId,
          kind: input.kind ?? existing.kind,
          title,
          content: input.content ?? existing.content,
          summary:
            input.summary !== undefined ? input.summary : existing.summary,
          tags: input.tags !== undefined ? tagsJson : existing.tags,
          meta: input.meta !== undefined ? metaJson : existing.meta,
          importance:
            input.importance !== undefined ? importance : existing.importance,
          updatedAt: new Date(),
        })
        .where(eq(memoryNodes.id, input.id))
        .returning()
        .get()
      return decodeMemoryNode(row!)
    }
  }

  // Dedupe by kind + title when no explicit id
  if (!input.id) {
    const dup = db
      .select()
      .from(memoryNodes)
      .where(
        and(
          eq(memoryNodes.kind, input.kind ?? "fact"),
          sql`lower(${memoryNodes.title}) = lower(${title})`,
        ),
      )
      .orderBy(desc(memoryNodes.updatedAt))
      .limit(1)
      .get()
    if (dup) {
      return upsertNode({ ...input, id: dup.id, title })
    }
  }

  const row = db
    .insert(memoryNodes)
    .values({
      id: input.id,
      modeId: input.modeId ?? null,
      kind: input.kind ?? "fact",
      title,
      content: input.content ?? "",
      summary: input.summary ?? null,
      tags: input.tags !== undefined ? tagsJson : "[]",
      meta: input.meta !== undefined ? metaJson : "{}",
      importance,
    })
    .returning()
    .get()
  return decodeMemoryNode(row)
}

/** Automatic «every owner message» echoes: kept findable, but below real facts. */
const ECHO_KIND = "memory"

/** How well a node answers the words: title and tags weigh most, an echo node counts a third. */
export function scoreNode(node: { kind: string; title: string; content: string; summary: string | null; tags: string; importance: number }, tokens: string[]): number {
  const title = node.title.toLowerCase()
  const tags = node.tags.toLowerCase()
  const summary = (node.summary ?? "").toLowerCase()
  const content = node.content.toLowerCase()
  let hits = 0
  let score = 0
  for (const token of tokens) {
    let word = 0
    if (title.includes(token)) word += 3
    if (tags.includes(token)) word += 2
    if (summary.includes(token)) word += 1.5
    if (content.includes(token)) word += 1
    if (word > 0) hits += 1
    score += word
  }
  if (hits === 0) return 0
  score += (hits / tokens.length) * 4 + node.importance * 0.3
  return node.kind === ECHO_KIND ? score * 0.35 : score
}

export function searchNodes(input: {
  query: string
  kind?: string
  modeId?: string | null
  limit?: number
  /** Days YYYY-MM-DD (owner's zone): nodes created or changed in the range also match. */
  from?: string
  to?: string
  timeZone?: string
}) {
  const db = getDatabase()
  const q = input.query.trim()
  const zone = searchTimeZone(input.timeZone)
  const range = dayRangeMs(zone, input.from, input.to)
  if (!q && !range) {
    return listNodes({
      kind: input.kind,
      modeId: input.modeId,
      limit: input.limit,
    })
  }

  // Words (any case, Russian endings folded) and the days the phrase names: a node matches when it has
  // one of the words or was made that day; the ranking then puts the nodes with most words first.
  const parsed = q ? parseSearch(q, zone) : { tokens: [] as string[], days: [] as string[], literals: [] as string[] }
  const ranges = [...daysRangeMs(zone, parsed.days), ...(range ? [range] : [])]
  const inDay = (r: { startMs: number; endMs: number }) => [
    and(gte(memoryNodes.createdAt, new Date(r.startMs)), lte(memoryNodes.createdAt, new Date(r.endMs))),
    and(gte(memoryNodes.updatedAt, new Date(r.startMs)), lte(memoryNodes.updatedAt, new Date(r.endMs))),
  ]
  const hits = [
    ...parsed.tokens.flatMap((token) => [memoryNodes.title, memoryNodes.content, memoryNodes.summary, memoryNodes.tags].map((column) => unicodeLikeSql(column, `%${token}%`))),
    ...parsed.literals.map((text) => unicodeLikeSql(memoryNodes.title, `%${text}%`)),
    ...ranges.flatMap(inDay),
  ]
  const conditions = [or(...hits)!]
  // An explicit from/to narrows the words too; a date inside the phrase only adds matches.
  if (range) conditions.push(or(...inDay(range))!)
  if (input.kind) conditions.push(eq(memoryNodes.kind, input.kind))
  if (input.modeId !== undefined && input.modeId !== null) {
    conditions.push(eq(memoryNodes.modeId, input.modeId))
  }

  const limit = input.limit ?? 40
  const rows = db
    .select()
    .from(memoryNodes)
    .where(and(...conditions))
    .orderBy(desc(memoryNodes.importance), desc(memoryNodes.updatedAt))
    .limit(Math.max(400, limit * 10))
    .all()
  const dayMatch = (row: MemoryNode) => ranges.some((r) => [row.createdAt, row.updatedAt].some((at) => at && at.getTime() >= r.startMs && at.getTime() <= r.endMs))
  return rows
    .map((row) => ({ row, score: scoreNode(row, parsed.tokens) + (dayMatch(row) ? 3 : 0) + (parsed.literals.some((t) => row.title.toLowerCase().includes(t)) ? 3 : 0) }))
    .filter((entry) => entry.score > 0)
    .sort((x, y) => y.score - x.score || (y.row.updatedAt?.getTime() ?? 0) - (x.row.updatedAt?.getTime() ?? 0))
    .slice(0, limit)
    .map((entry) => decodeMemoryNode(entry.row))
}

/** Convenience overload for callers that pass a bare query string. */
export function search(query: string, limit = 20) {
  return searchNodes({ query, limit })
}

export function link(input: {
  fromNodeId: string
  toNodeId: string
  relation?: MemoryRelation | string
  weight?: number | null
  note?: string | null
}) {
  const db = getDatabase()
  if (input.fromNodeId === input.toNodeId) {
    throw new Error("Cannot link a memory node to itself")
  }
  const relation = input.relation ?? "related"
  const existing = db
    .select()
    .from(memoryEdges)
    .where(
      and(
        eq(memoryEdges.fromNodeId, input.fromNodeId),
        eq(memoryEdges.toNodeId, input.toNodeId),
        eq(memoryEdges.relation, relation),
      ),
    )
    .get()
  if (existing) {
    if (input.weight !== undefined || input.note !== undefined) {
      return db
        .update(memoryEdges)
        .set({
          weight: input.weight !== undefined ? input.weight : existing.weight,
          note: input.note !== undefined ? input.note : existing.note,
        })
        .where(eq(memoryEdges.id, existing.id))
        .returning()
        .get()!
    }
    return existing
  }
  return db
    .insert(memoryEdges)
    .values({
      fromNodeId: input.fromNodeId,
      toNodeId: input.toNodeId,
      relation,
      weight: input.weight ?? null,
      note: input.note ?? null,
    })
    .returning()
    .get()
}

export function linkMany(
  edges: Array<{
    fromNodeId: string
    toNodeId: string
    relation?: MemoryRelation | string
    weight?: number | null
    note?: string | null
  }>,
) {
  return edges.map((e) => link(e))
}

/** Full graph slice for canvas (nodes + edges between them). */
export function listGraph(input?: { limit?: number; kind?: string }) {
  const limit = Math.min(500, Math.max(20, input?.limit ?? 220))
  const nodes = listNodes({ kind: input?.kind, limit })
  const ids = nodes.map((n) => n.id)
  const idSet = new Set(ids)
  const db = getDatabase()
  // Query only edges that start in the slice (chunked to stay under SQLite's
  // bound-parameter limit) and keep those that also end in it.
  const CHUNK = 900
  const edges: MemoryEdge[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const rows = db
      .select()
      .from(memoryEdges)
      .where(
        ids.length <= CHUNK
          ? and(
              inArray(memoryEdges.fromNodeId, chunk),
              inArray(memoryEdges.toNodeId, chunk),
            )
          : inArray(memoryEdges.fromNodeId, chunk),
      )
      .all()
    for (const edge of rows) {
      if (idSet.has(edge.toNodeId)) edges.push(edge)
    }
  }
  return { nodes, edges }
}

export function neighborhood(
  nodeIdOrInput: string | { nodeId: string; depth?: number; limit?: number },
  depthArg?: number,
): {
  node: DecodedMemoryNode | null
  nodes: DecodedMemoryNode[]
  edges: MemoryEdge[]
} {
  const input =
    typeof nodeIdOrInput === "string"
      ? { nodeId: nodeIdOrInput, depth: depthArg ?? 1 }
      : nodeIdOrInput
  const db = getDatabase()
  const depth = Math.max(1, Math.min(3, input.depth ?? 1))
  const limit = input.limit ?? 80

  const center = getNode(input.nodeId)
  if (!center) return { node: null, nodes: [], edges: [] }

  const nodeMap = new Map<string, DecodedMemoryNode>()
  nodeMap.set(center.id, center)
  let frontier = [center.id]
  const allEdges: MemoryEdge[] = []
  const edgeIds = new Set<string>()

  for (let d = 0; d < depth; d++) {
    if (frontier.length === 0 || nodeMap.size >= limit) break
    const edges = db
      .select()
      .from(memoryEdges)
      .where(
        or(
          inArray(memoryEdges.fromNodeId, frontier),
          inArray(memoryEdges.toNodeId, frontier),
        ),
      )
      .all()

    const nextIds = new Set<string>()
    for (const edge of edges) {
      if (!edgeIds.has(edge.id)) {
        edgeIds.add(edge.id)
        allEdges.push(edge)
      }
      nextIds.add(edge.fromNodeId)
      nextIds.add(edge.toNodeId)
    }

    const missing = [...nextIds].filter((id) => !nodeMap.has(id))
    if (missing.length > 0) {
      const rows = db
        .select()
        .from(memoryNodes)
        .where(inArray(memoryNodes.id, missing))
        .all()
      for (const row of rows) {
        if (nodeMap.size >= limit) break
        nodeMap.set(row.id, decodeMemoryNode(row))
      }
    }
    frontier = missing.filter((id) => nodeMap.has(id))
  }

  return {
    node: center,
    nodes: [...nodeMap.values()],
    edges: allEdges,
  }
}

export function deleteNode(id: string) {
  const db = getDatabase()
  db.delete(memoryEdges)
    .where(or(eq(memoryEdges.fromNodeId, id), eq(memoryEdges.toNodeId, id)))
    .run()
  db.delete(memoryNodes).where(eq(memoryNodes.id, id)).run()
  return { success: true }
}

export function deleteEdge(id: string) {
  const db = getDatabase()
  db.delete(memoryEdges).where(eq(memoryEdges.id, id)).run()
  return { success: true }
}

/** Alias matching API surface. */
export const list = listNodes
export const get = getNode

/** Ensure a person-kind memory node exists (used by mcp-handlers / hub). */
export function ensurePersonNode(personId: string, name: string) {
  const db = getDatabase()
  const existing = db
    .select()
    .from(memoryNodes)
    .where(
      and(
        eq(memoryNodes.kind, "person"),
        or(
          like(memoryNodes.meta, `%"personId":"${personId}"%`),
          sql`lower(${memoryNodes.title}) = lower(${name})`,
        ),
      ),
    )
    .limit(1)
    .get()
  if (existing) return decodeMemoryNode(existing)
  return upsertNode({
    kind: "person",
    title: name,
    content: `Person dossier: ${name}`,
    meta: { personId },
    importance: 3,
    tags: ["person"],
  })
}

function normalizeCaptureKey(title: string, content: string): string {
  return `${title}\n${content}`
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200)
}

/** True if a near-identical node was written in the last N minutes (MCP or auto). */
function recentlyCaptured(
  title: string,
  content: string,
  withinMs = 10 * 60 * 1000,
): boolean {
  const key = normalizeCaptureKey(title, content)
  if (!key) return true
  const since = Date.now() - withinMs
  const db = getDatabase()
  const recent = db
    .select()
    .from(memoryNodes)
    .orderBy(desc(memoryNodes.updatedAt))
    .limit(80)
    .all()
  for (const row of recent) {
    const updated =
      row.updatedAt instanceof Date
        ? row.updatedAt.getTime()
        : Number(row.updatedAt ?? 0)
    if (!updated || updated < since) continue
    const other = normalizeCaptureKey(row.title, row.content ?? "")
    if (other === key) return true
    if (
      other.length >= 12 &&
      key.length >= 12 &&
      (other.includes(key.slice(0, 40)) || key.includes(other.slice(0, 40)))
    ) {
      return true
    }
  }
  return false
}

function supersedeOwnershipFacts(query: string, newFactId: string) {
  const q = query.toLowerCase()
  const tokens = q
    // i18n-ignore: regex over Russian user input
    .split(/[^a-zа-яё0-9]+/i)
    .filter((t) => t.length >= 3)
    .slice(0, 6)
  if (tokens.length === 0) return
  const db = getDatabase()
  const candidates = db
    .select()
    .from(memoryNodes)
    .where(
      and(
        or(eq(memoryNodes.kind, "fact"), eq(memoryNodes.kind, "task"))!,
        // Only facts captured as ownership statements can be superseded.
        like(memoryNodes.tags, "%ownership%"),
      ),
    )
    .orderBy(desc(memoryNodes.updatedAt))
    .limit(20)
    .all()

  for (const row of candidates) {
    if (row.id === newFactId) continue
    const blob = `${row.title} ${row.content}`.toLowerCase()
    if (!tokens.some((t) => blob.includes(t))) continue
    const meta = {
      ...parseJsonObject(row.meta),
      supersededBy: newFactId,
      supersededAt: Date.now(),
    }
    db.update(memoryNodes)
      .set({
        importance: Math.min(row.importance ?? 0, 1),
        meta: JSON.stringify(meta),
        updatedAt: new Date(),
      })
      .where(eq(memoryNodes.id, row.id))
      .run()
    try {
      link({
        fromNodeId: newFactId,
        toNodeId: row.id,
        relation: "contradicts",
        note: "superseded ownership/goal",
      })
    } catch {
      // ignore link failures
    }
  }
}

function captureOneFact(
  content: string,
  modeId: string | null | undefined,
  extraTags: string[] = [],
): DecodedMemoryNode | null {
  const trimmed = content.trim()
  if (trimmed.length < 3) return null
  const title = trimmed.slice(0, 40)
  if (recentlyCaptured(title, trimmed)) return null
  return upsertNode({
    kind: "fact",
    title,
    content: trimmed,
    importance: 3,
    modeId: modeId ?? null,
    tags: ["auto-capture", "auto", ...extraTags],
  })
}

/**
 * Heuristic durable-fact capture from a Hub turn (EN + RU). People are not
 * guessed from the text: a capitalised word after «с»/«про» made a new person per
 * grammatical case («Лианой», «Лианку») and from plain words («Потом», «Мне»).
 * The Hub agent records people through the `people` tool instead.
 */
export function captureFactsFromTurn(input: {
  userText: string
  assistantText: string
  modeId?: string | null
}): { facts: DecodedMemoryNode[] } {
  const user = input.userText
  const blob = `${user}\n${input.assistantText}`
  const facts: DecodedMemoryNode[] = []

  const factPatterns = [
    /\b(?:i am|i'm|my name is)\s+([^.!?\n]{2,60})/gi,
    /\b(?:i live in|i work at|i work as|my job is)\s+([^.!?\n]{2,60})/gi,
    /\b(?:i prefer|i hate|i love|i don't like|i dislike)\s+([^.!?\n]{2,60})/gi,
    /\b(?:remember that|note that|important:)\s+([^.!?\n]{2,80})/gi,
    // i18n-ignore: regex over Russian user input
    /(?:меня зовут|я\s*[—\-]\s*|я живу(?: в)?|я работаю(?: в| на| как)?|купил(?:а)?|друг|подруга)\s+([^.!?\n]{2,80})/gi,
  ]
  for (const re of factPatterns) {
    let m: RegExpExecArray | null
    while ((m = re.exec(blob))) {
      const full = m[0].trim()
      const content = full.length > m[1].trim().length + 2 ? full : m[1].trim()
      const node = captureOneFact(content, input.modeId)
      if (node) facts.push(node)
    }
  }

  const ownership =
    // i18n-ignore: regex over Russian user input
    /(?:купил(?:а)?|приобрёл|приобрел|езжу на|цель .+ закрыт|goal .+ (?:done|closed))\s+([^.!?\n]{2,80})/gi
  let om: RegExpExecArray | null
  while ((om = ownership.exec(user))) {
    const content = om[0].trim()
    let node = captureOneFact(content, input.modeId, ["ownership"])
    if (node) {
      facts.push(node)
    } else {
      // Same-turn / MCP dedup — still supersede stale ownership against existing node
      node =
        facts.find((f) =>
          normalizeCaptureKey(f.title, f.content).includes(
            normalizeCaptureKey(content, content).slice(0, 40),
          ),
        ) ??
        searchNodes({ query: content.slice(0, 40), kind: "fact", limit: 3 })[0] ??
        null
    }
    if (node) supersedeOwnershipFacts(content, node.id)
  }

  return { facts }
}

/** Namespace used by hub-turn / mcp-handlers. */
export const memoryGraph = {
  upsertNode,
  getNode,
  search,
  searchNodes,
  link,
  linkMany,
  neighborhood,
  listGraph,
  list: listNodes,
  deleteNode,
  deleteEdge,
  ensurePersonNode,
  captureFactsFromTurn,
}
