/**
 * One search over everything the owner may mean by «my note from the 21st»: diary and space pages (every
 * space), memory nodes, person board items, dossiers and logged interactions. Each hit says where it
 * lives, when it was made and shows a snippet, so the agent can open the right one with the matching tool.
 */
import { and, desc, gte, lte, or } from "drizzle-orm"
import { getDatabase, unicodeLikeSql } from "../db"
import { people, personBoardItems, personInteractions } from "../db/schema"
import { listDiaryEntries } from "./diary"
import { searchNodes } from "./memory-graph"
import { daysRangeMs, dayRangeMs, parseSearch, snippetAround } from "./search-query"
import { searchTimeZone, ymdInZone } from "./zoned-dates"

export type RecallSource = "diary" | "memory" | "person_board" | "dossier" | "interaction"

export interface RecallHit {
  source: RecallSource
  id: string
  title: string
  /** ISO instant of the last change (interaction: when it happened). */
  date: string
  /** The same instant as a calendar day in the owner's zone. */
  day: string
  snippet: string
  score: number
  /** Where to open it: diary entries carry spaceId/folderId, person items personId/personName, memory nodes kind. */
  where: Record<string, string | null>
}

const at = (value: Date | null | undefined) => value?.getTime() ?? 0

export function recall(input: { query?: string; from?: string; to?: string; limit?: number; timeZone?: string; sources?: RecallSource[] }): RecallHit[] {
  const zone = searchTimeZone(input.timeZone)
  const query = (input.query ?? "").trim()
  const limit = Math.max(1, Math.min(input.limit ?? 20, 100))
  const parsed = parseSearch(query, zone)
  const explicit = dayRangeMs(zone, input.from, input.to)
  const ranges = [...daysRangeMs(zone, parsed.days), ...(explicit ? [explicit] : [])]
  const want = (source: RecallSource) => !input.sources?.length || input.sources.includes(source)
  const db = getDatabase()
  const hits: RecallHit[] = []
  const stamp = (value: Date | null | undefined) => {
    const ms = at(value)
    return { date: new Date(ms).toISOString(), day: ymdInZone(ms, zone) }
  }
  const inRanges = (...values: Array<Date | null | undefined>) => ranges.some((r) => values.some((v) => at(v) >= r.startMs && at(v) <= r.endMs && at(v) > 0))
  /** SQL for «has a word, or falls in a named day» on one table. */
  const textOrDay = (columns: unknown[], dates: Parameters<typeof gte>[0][]) => {
    const parts = [
      ...parsed.tokens.flatMap((token) => columns.map((column) => unicodeLikeSql(column, `%${token}%`))),
      ...ranges.flatMap((r) => dates.map((date) => and(gte(date, new Date(r.startMs)), lte(date, new Date(r.endMs))))),
    ].filter(Boolean)
    return parts.length ? or(...parts) : undefined
  }
  const score = (fields: string[], titleField: string, base: number, day: boolean) => {
    const lower = fields.map((f) => f.toLowerCase())
    const title = titleField.toLowerCase()
    let found = 0
    let total = 0
    for (const token of parsed.tokens) {
      const inTitle = title.includes(token)
      const inBody = lower.some((f) => f.includes(token))
      if (inTitle || inBody) found += 1
      total += (inTitle ? 3 : 0) + (inBody ? 1 : 0)
    }
    return base + total + (parsed.tokens.length ? (found / parsed.tokens.length) * 3 : 0) + (day ? 3 : 0)
  }

  if (want("diary")) {
    const rows = listDiaryEntries({ search: query, from: input.from, to: input.to, omitContent: true, limit, timeZone: zone, sort: "updated" })
    for (const row of rows) {
      hits.push({
        source: "diary", id: row.id, title: row.title, ...stamp(row.updatedAt ?? row.createdAt), snippet: row.snippet ?? "",
        score: score([row.snippet ?? ""], row.title, 2, inRanges(row.createdAt, row.updatedAt)),
        where: { spaceId: row.spaceId, folderId: row.folderId ?? null, tool: "documents.read" },
      })
    }
  }

  if (want("memory")) {
    for (const node of searchNodes({ query, from: input.from, to: input.to, limit, timeZone: zone })) {
      const text = node.summary || node.content
      hits.push({
        source: "memory", id: node.id, title: node.title, ...stamp(node.updatedAt ?? node.createdAt), snippet: snippetAround(text, parsed.tokens),
        score: score([node.content, node.summary ?? ""], node.title, node.kind === "memory" ? 0.2 : 1.5, inRanges(node.createdAt, node.updatedAt)) * (node.kind === "memory" ? 0.4 : 1),
        where: { kind: node.kind, tool: "memory_graph.get" },
      })
    }
  }

  const names = new Map(db.select({ id: people.id, name: people.name }).from(people).all().map((p) => [p.id, p.name]))
  const noFilter = !query && ranges.length === 0

  if (want("person_board")) {
    const cond = noFilter ? undefined : textOrDay([personBoardItems.title, personBoardItems.body], [personBoardItems.createdAt, personBoardItems.updatedAt])
    if (noFilter || cond) {
      for (const row of db.select().from(personBoardItems).where(cond).orderBy(desc(personBoardItems.createdAt)).limit(limit).all()) {
        hits.push({
          source: "person_board", id: row.id, title: row.title || names.get(row.personId) || "", ...stamp(row.createdAt), snippet: snippetAround(row.body || row.title, parsed.tokens),
          score: score([row.body], row.title, 1.5, inRanges(row.createdAt, row.updatedAt)),
          where: { personId: row.personId, personName: names.get(row.personId) ?? null, tool: "people.dossier" },
        })
      }
    }
  }

  // Dated notes live on the board (a dossier append is a dated item), so a day alone does not list whole dossiers.
  if (want("dossier") && !(ranges.length && !parsed.tokens.length)) {
    const cond = noFilter ? undefined : textOrDay([people.name, people.notes], [people.updatedAt])
    if (noFilter || cond) {
      for (const row of db.select().from(people).where(cond).orderBy(desc(people.updatedAt)).limit(limit).all()) {
        // A dossier counts for a day only when its words match too: «changed that day» alone would list everyone touched.
        if (parsed.tokens.length && !parsed.tokens.some((t) => `${row.name} ${row.notes}`.toLowerCase().includes(t))) continue
        hits.push({
          source: "dossier", id: row.id, title: row.name, ...stamp(row.updatedAt ?? row.createdAt), snippet: snippetAround(row.notes, parsed.tokens),
          score: score([row.notes], row.name, 1, inRanges(row.updatedAt)),
          where: { personId: row.id, tool: "people.dossier" },
        })
      }
    }
  }

  if (want("interaction")) {
    const cond = noFilter ? undefined : textOrDay([personInteractions.summary], [personInteractions.happenedAt])
    if (noFilter || cond) {
      for (const row of db.select().from(personInteractions).where(cond).orderBy(desc(personInteractions.happenedAt)).limit(limit).all()) {
        hits.push({
          source: "interaction", id: row.id, title: `${names.get(row.personId) ?? ""} · ${row.type}`.trim(), ...stamp(row.happenedAt), snippet: snippetAround(row.summary, parsed.tokens),
          score: score([row.summary], "", 1, inRanges(row.happenedAt)),
          where: { personId: row.personId, personName: names.get(row.personId) ?? null, tool: "people.dossier" },
        })
      }
    }
  }

  return hits.sort((a, b) => b.score - a.score || b.date.localeCompare(a.date)).slice(0, limit)
}
