/**
 * System agents: storage, seeding and lookup (`gora_agents`). Seeded built-ins are inserted once by `builtin_key`
 * and never overwritten afterwards, so the owner's edits stay. The name and description of a built-in the owner
 * did not rename are shown in the current language.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm"
import { getDatabase } from "../db"
import { goraAgents, type GoraAgent } from "../db/schema"
import { tm, tmIn } from "../i18n"
import { catalogs } from "../../../shared/i18n/catalogs"
import type { Locale } from "../../../shared/i18n"
import {
  AGENT_SLUG_RE,
  agentToolsSchema,
  type AgentTools,
  type CreateAgentInput,
  type GoraAgentView,
} from "../../../shared/gora-agents"
import { BUILTIN_AGENTS } from "./builtins"

export class GoraAgentError extends Error {
  constructor(message: string, readonly code: "not_found" | "archived" | "invalid" | "conflict") {
    super(message)
    this.name = "GoraAgentError"
  }
}

/** Default stored language of seeded names (the source catalog). */
const SEED_LOCALE: Locale = "ru"

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try { return JSON.parse(raw) as T } catch { return fallback }
}

function parseSkills(raw: string | null | undefined): string[] {
  const value = parseJson<unknown>(raw, [])
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

function parseTools(raw: string | null | undefined): AgentTools {
  const parsed = agentToolsSchema.safeParse(parseJson<unknown>(raw, {}))
  return parsed.success ? parsed.data : {}
}

function isSeededText(key: string, stored: string | null | undefined): boolean {
  if (stored == null) return false
  return (Object.keys(catalogs) as Locale[]).some((locale) => tmIn(locale, key) === stored)
}

/** The row as the app shows it: a built-in's untouched name and description in the owner's language. */
export function toView(row: GoraAgent): GoraAgentView {
  let name = row.name
  let description = row.description
  if (row.kind === "system" && row.builtinKey) {
    const base = `goraAgents.builtin.${row.builtinKey}`
    if (isSeededText(`${base}.name`, row.name)) name = tm(`${base}.name`)
    if (isSeededText(`${base}.description`, row.description)) description = tm(`${base}.description`)
  }
  return {
    id: row.id,
    slug: row.slug,
    name,
    description,
    icon: row.icon,
    color: row.color,
    systemPrompt: row.systemPrompt,
    skills: parseSkills(row.skills),
    specialization: row.specialization,
    engine: row.engine,
    model: row.model,
    effort: row.effort,
    tools: parseTools(row.tools),
    kind: row.kind === "system" ? "system" : "user",
    builtinKey: row.builtinKey,
    sortOrder: row.sortOrder,
    archived: row.archivedAt != null,
    revision: row.revision,
    createdAt: row.createdAt ? row.createdAt.getTime() : 0,
    updatedAt: row.updatedAt ? row.updatedAt.getTime() : 0,
  }
}

const seededDatabases = new WeakSet<object>()

/** Insert the built-ins that are missing (by `builtin_key`). Existing rows, edited or archived, are left alone. */
export function seedBuiltinAgents(): number {
  const db = getDatabase()
  let inserted = 0
  const now = new Date()
  const taken = new Set(db.select({ slug: goraAgents.slug }).from(goraAgents).all().map((row) => row.slug))
  const keys = new Set(
    db.select({ key: goraAgents.builtinKey }).from(goraAgents).all().map((row) => row.key).filter((key): key is string => !!key),
  )
  for (const seed of BUILTIN_AGENTS) {
    if (keys.has(seed.key)) continue
    let slug = seed.slug
    // A user agent already uses the handle: the built-in gets a suffix rather than failing the seed.
    for (let n = 2; taken.has(slug); n++) slug = `${seed.slug}-${n}`
    taken.add(slug)
    db.insert(goraAgents).values({
      slug,
      name: tmIn(SEED_LOCALE, `goraAgents.builtin.${seed.key}.name`),
      description: tmIn(SEED_LOCALE, `goraAgents.builtin.${seed.key}.description`),
      icon: seed.icon,
      color: seed.color,
      systemPrompt: seed.systemPrompt,
      skills: "[]",
      specialization: seed.specialization,
      tools: JSON.stringify(seed.tools),
      kind: "system",
      builtinKey: seed.key,
      sortOrder: seed.sortOrder,
      createdAt: now,
      updatedAt: now,
    }).run()
    inserted++
  }
  return inserted
}

function ensureSeeded(): void {
  const db = getDatabase()
  if (seededDatabases.has(db as object)) return
  seedBuiltinAgents()
  seededDatabases.add(db as object)
}

export function listAgents(options: { includeArchived?: boolean } = {}): GoraAgentView[] {
  ensureSeeded()
  const db = getDatabase()
  const rows = db.select().from(goraAgents)
    .where(options.includeArchived ? undefined : isNull(goraAgents.archivedAt))
    .orderBy(asc(goraAgents.sortOrder), asc(goraAgents.createdAt), asc(goraAgents.name)).all()
  return rows.map(toView)
}

/** The row by id or slug (archived included); null when there is none. */
export function findAgentRow(idOrSlug: string): GoraAgent | null {
  ensureSeeded()
  const key = idOrSlug.trim().replace(/^@/, "")
  if (!key) return null
  const db = getDatabase()
  return db.select().from(goraAgents).where(eq(goraAgents.id, key)).get()
    ?? db.select().from(goraAgents).where(eq(goraAgents.slug, key.toLowerCase())).get()
    ?? null
}

export function getAgent(idOrSlug: string): GoraAgentView | null {
  const row = findAgentRow(idOrSlug)
  return row ? toView(row) : null
}

/** An agent a task, a subagent or a chat may run as: it exists and is not archived. */
export function resolveAgent(idOrSlug: string): GoraAgentView {
  const row = findAgentRow(idOrSlug)
  if (!row) throw new GoraAgentError(tm("goraAgents.errors.notFound", { agent: idOrSlug }), "not_found")
  if (row.archivedAt) throw new GoraAgentError(tm("goraAgents.errors.archived", { agent: toView(row).name }), "archived")
  return toView(row)
}

/** Like resolveAgent, but null when it does not resolve (callers that fall back to other agent types). */
export function tryResolveAgent(idOrSlug: string): GoraAgentView | null {
  try { return resolveAgent(idOrSlug) } catch { return null }
}

export function slugify(name: string): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32)
  return AGENT_SLUG_RE.test(base) ? base : `agent-${base || "x"}`.slice(0, 40)
}

function freeSlug(wanted: string): string {
  const db = getDatabase()
  let slug = wanted
  for (let n = 2; db.select({ id: goraAgents.id }).from(goraAgents).where(eq(goraAgents.slug, slug)).get(); n++) {
    const suffix = `-${n}`
    slug = `${wanted.slice(0, 40 - suffix.length)}${suffix}`
  }
  return slug
}

function cleanText(value: string | null | undefined): string | null {
  const text = value?.trim()
  return text ? text : null
}

export function createAgent(input: CreateAgentInput, extra: { kind?: "system" | "user"; sortOrder?: number } = {}): GoraAgentView {
  ensureSeeded()
  const db = getDatabase()
  let slug: string
  if (input.slug) {
    if (!AGENT_SLUG_RE.test(input.slug)) throw new GoraAgentError(tm("goraAgents.errors.slugInvalid"), "invalid")
    if (db.select({ id: goraAgents.id }).from(goraAgents).where(eq(goraAgents.slug, input.slug)).get()) {
      throw new GoraAgentError(tm("goraAgents.errors.slugTaken", { slug: input.slug }), "conflict")
    }
    slug = input.slug
  } else slug = freeSlug(slugify(input.name))
  const now = new Date()
  const max = db.select({ value: sql<number>`coalesce(max(${goraAgents.sortOrder}), 0)` }).from(goraAgents).get()?.value ?? 0
  const row = db.insert(goraAgents).values({
    slug,
    name: input.name.trim(),
    description: input.description ?? "",
    icon: cleanText(input.icon),
    color: cleanText(input.color),
    systemPrompt: input.systemPrompt ?? "",
    skills: JSON.stringify([...new Set(input.skills ?? [])]),
    specialization: cleanText(input.specialization),
    engine: cleanText(input.engine),
    model: cleanText(input.model),
    effort: cleanText(input.effort),
    tools: JSON.stringify(input.tools ?? {}),
    kind: extra.kind ?? "user",
    sortOrder: extra.sortOrder ?? Math.max(100, max + 10),
    createdAt: now,
    updatedAt: now,
  }).returning().get()
  return toView(row!)
}

export type AgentPatch = Partial<Omit<CreateAgentInput, "skills" | "tools">> & { skills?: string[]; tools?: AgentTools }

export function updateAgent(id: string, patch: AgentPatch): GoraAgentView {
  const db = getDatabase()
  const row = findAgentRow(id)
  if (!row) throw new GoraAgentError(tm("goraAgents.errors.notFound", { agent: id }), "not_found")
  const set: Partial<typeof goraAgents.$inferInsert> = {}
  if (patch.slug !== undefined && patch.slug !== row.slug) {
    if (row.kind === "system") throw new GoraAgentError(tm("goraAgents.errors.builtinSlug"), "invalid")
    if (!AGENT_SLUG_RE.test(patch.slug)) throw new GoraAgentError(tm("goraAgents.errors.slugInvalid"), "invalid")
    if (db.select({ id: goraAgents.id }).from(goraAgents).where(eq(goraAgents.slug, patch.slug)).get()) {
      throw new GoraAgentError(tm("goraAgents.errors.slugTaken", { slug: patch.slug }), "conflict")
    }
    set.slug = patch.slug
  }
  // A built-in the owner did not rename keeps showing in the current language: store the name only when it is a change.
  const shown = toView(row)
  if (patch.name !== undefined && patch.name.trim() !== shown.name) set.name = patch.name.trim()
  if (patch.description !== undefined && patch.description !== shown.description) set.description = patch.description
  if (patch.icon !== undefined) set.icon = cleanText(patch.icon)
  if (patch.color !== undefined) set.color = cleanText(patch.color)
  if (patch.systemPrompt !== undefined) set.systemPrompt = patch.systemPrompt
  if (patch.skills !== undefined) set.skills = JSON.stringify([...new Set(patch.skills)])
  if (patch.specialization !== undefined) set.specialization = cleanText(patch.specialization)
  if (patch.engine !== undefined) set.engine = cleanText(patch.engine)
  if (patch.model !== undefined) set.model = cleanText(patch.model)
  if (patch.effort !== undefined) set.effort = cleanText(patch.effort)
  if (patch.tools !== undefined) set.tools = JSON.stringify(patch.tools)
  if (Object.keys(set).length === 0) return shown
  const updated = db.update(goraAgents)
    .set({ ...set, updatedAt: new Date(), revision: sql`${goraAgents.revision} + 1` as unknown as number })
    .where(eq(goraAgents.id, row.id)).returning().get()
  return toView(updated!)
}

export function archiveAgent(id: string, archived = true): GoraAgentView {
  const db = getDatabase()
  const row = findAgentRow(id)
  if (!row) throw new GoraAgentError(tm("goraAgents.errors.notFound", { agent: id }), "not_found")
  const updated = db.update(goraAgents)
    .set({ archivedAt: archived ? (row.archivedAt ?? new Date()) : null, updatedAt: new Date(), revision: sql`${goraAgents.revision} + 1` as unknown as number })
    .where(eq(goraAgents.id, row.id)).returning().get()
  return toView(updated!)
}

export function duplicateAgent(id: string): GoraAgentView {
  const source = getAgent(id)
  if (!source) throw new GoraAgentError(tm("goraAgents.errors.notFound", { agent: id }), "not_found")
  return createAgent({
    name: `${source.name} 2`,
    description: source.description,
    icon: source.icon,
    color: source.color,
    systemPrompt: source.systemPrompt,
    skills: source.skills,
    specialization: source.specialization,
    engine: source.engine,
    model: source.model,
    effort: source.effort,
    tools: source.tools,
  })
}

/** Active agents that attach the named skill (the skills tab's «используется агентами»). */
export function agentsUsingSkill(skillName: string): Array<{ id: string; slug: string; name: string }> {
  return listAgents()
    .filter((agent) => agent.skills.includes(skillName))
    .map((agent) => ({ id: agent.id, slug: agent.slug, name: agent.name }))
}
