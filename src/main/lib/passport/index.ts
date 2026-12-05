/**
 * «Паспорт» проекта on the server: the facts per project, the needs agents declare, and the owner's decisions on what
 * an agent made up in a version. Records live in the key/value store (so they are in the backup). The agents read the
 * passport in their instructions (`passportSectionForChat`) and through the `passport` tool (`runPassportTool`).
 */
import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { z } from "zod"
import {
  applyFact,
  fieldForKind,
  normalizePassport,
  PASSPORT_FIELDS,
  PASSPORT_FIELD_MAX,
  PASSPORT_NEED_MAX,
  passportGuide,
  passportHas,
  passportLines,
  type MadeUpItem,
  type MadeUpKind,
  type MadeUpResolution,
  type Passport,
  type PassportField,
  type PassportNeed,
  type PassportQuestionView,
} from "../../../shared/passport"
import { chats, getDatabase } from "../db"
import { getJson, setJson } from "../db/kv"
import { tm } from "../i18n"
import { notifyWaitingChanged } from "../waiting/events"

const NEEDS_KEY = "passport.needs"
const MARKS_KEY = "passport.marks"
const passportKey = (projectId: string) => `passport.v1:${projectId}`
const MAX_NEEDS = 200

type Marks = Record<string, Record<string, { r: MadeUpResolution; replacement?: string }>>

export function getPassport(projectId: string): Passport {
  return normalizePassport(getJson<unknown>(passportKey(projectId)))
}

export function savePassport(projectId: string, patch: Partial<Record<PassportField, string>>, now = Date.now()): Passport {
  const current = getPassport(projectId)
  const next = { ...current, updatedAt: now }
  for (const field of PASSPORT_FIELDS) {
    const value = patch[field]
    if (typeof value === "string") next[field] = value.slice(0, PASSPORT_FIELD_MAX)
  }
  setJson(passportKey(projectId), next)
  return next
}

export function projectOfChat(chatId: string): string | null {
  try {
    return getDatabase().select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()?.projectId ?? null
  } catch {
    return null
  }
}

const loadNeeds = (): Record<string, PassportNeed> => getJson<Record<string, PassportNeed>>(NEEDS_KEY) ?? {}
const saveNeeds = (needs: Record<string, PassportNeed>): void => {
  notifyWaitingChanged()
  const all = Object.values(needs).sort((a, b) => b.createdAt - a.createdAt)
  const kept = Object.fromEntries(all.slice(0, MAX_NEEDS).map((need) => [need.id, need]))
  setJson(NEEDS_KEY, kept)
}
const loadMarks = (): Marks => getJson<Marks>(MARKS_KEY) ?? {}

function mark(chatId: string, key: string, r: MadeUpResolution, replacement?: string): void {
  const marks = loadMarks()
  marks[chatId] = { ...(marks[chatId] ?? {}), [key]: { r, ...(replacement ? { replacement } : {}) } }
  setJson(MARKS_KEY, marks)
  notifyWaitingChanged()
}

/** An agent says it needs a fact the passport lacks. The same open need of a chat is not asked twice. */
export function declareNeed(chatId: string, input: { what: string; placeholder: string; where?: string; field?: PassportField | null }, now = Date.now()): PassportNeed | null {
  const projectId = projectOfChat(chatId)
  if (!projectId) return null
  const what = input.what.trim().slice(0, PASSPORT_NEED_MAX.what)
  if (!what) return null
  const placeholder = input.placeholder.trim().slice(0, PASSPORT_NEED_MAX.placeholder)
  const needs = loadNeeds()
  const twin = Object.values(needs).find((need) => need.chatId === chatId && need.status !== "answered" && need.what.toLowerCase() === what.toLowerCase())
  if (twin) {
    needs[twin.id] = { ...twin, placeholder: placeholder || twin.placeholder, where: (input.where ?? twin.where).trim().slice(0, PASSPORT_NEED_MAX.where) }
    saveNeeds(needs)
    return needs[twin.id]!
  }
  const need: PassportNeed = {
    id: randomUUID().replace(/-/g, "").slice(0, 16),
    projectId,
    chatId,
    what,
    placeholder,
    where: (input.where ?? "").trim().slice(0, PASSPORT_NEED_MAX.where),
    field: input.field && PASSPORT_FIELDS.includes(input.field) ? input.field : null,
    createdAt: now,
    status: "open",
  }
  needs[need.id] = need
  saveNeeds(needs)
  return need
}

/** The project's open questions for the feed (the chat still exists). */
export function listQuestions(projectId: string, chatNames: Map<string, string>): PassportQuestionView[] {
  return Object.values(loadNeeds())
    .filter((need) => need.projectId === projectId && need.status === "open" && chatNames.has(need.chatId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((need) => ({ id: need.id, chatId: need.chatId, chatName: chatNames.get(need.chatId) ?? "", what: need.what, placeholder: need.placeholder, where: need.where, createdAt: need.createdAt }))
}

export function needsOfProject(projectId: string): PassportNeed[] {
  return Object.values(loadNeeds()).filter((need) => need.projectId === projectId)
}

/** The owner answered a question: the value goes into the passport. The caller sends the agent its line. */
export function answerNeed(needId: string, value: string): { need: PassportNeed; passport: Passport } | null {
  const needs = loadNeeds()
  const need = needs[needId]
  const clean = value.trim().slice(0, 500)
  if (!need || !clean) return null
  const passport = applyFact(getPassport(need.projectId), need.field ?? "extra", clean, need.what)
  setJson(passportKey(need.projectId), passport)
  const answered: PassportNeed = { ...need, status: "answered", answer: clean }
  needs[needId] = answered
  saveNeeds(needs)
  mark(need.chatId, `need:${need.id}`, "replaced", clean)
  return { need: answered, passport }
}

/** «Пока оставить заглушку»: the question leaves the feed, the placeholder stays on the card to decide on. */
export function stubNeed(needId: string): boolean {
  const needs = loadNeeds()
  const need = needs[needId]
  if (!need || need.status !== "open") return false
  needs[needId] = { ...need, status: "stub" }
  saveNeeds(needs)
  return true
}

/** The made-up list of a chat's card: the scan merged with the declared needs, the owner's decisions applied. */
export function madeUpForCard(chatId: string, projectId: string, scanned: readonly MadeUpItem[]): MadeUpItem[] {
  const passport = getPassport(projectId)
  const marks = loadMarks()[chatId] ?? {}
  const items: MadeUpItem[] = []
  for (const item of scanned) {
    const decided = marks[item.key]
    if (!decided && passportHas(passport, item.kind, item.value)) continue
    const labelled = item.label ? item : { ...item, label: labelOfKind(item.kind) }
    items.push(decided ? { ...labelled, resolution: decided.r, ...(decided.replacement ? { replacement: decided.replacement } : {}) } : labelled)
  }
  const needs = needsOfProject(projectId)
    .filter((need) => need.chatId === chatId)
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(-20)
  for (const need of needs) {
    const key = `need:${need.id}`
    const decided = marks[key]
    items.push({
      key,
      kind: "other",
      value: need.placeholder || need.what,
      source: "declared",
      label: need.what,
      where: need.where,
      needId: need.id,
      ...(decided ? { resolution: decided.r, ...(decided.replacement ? { replacement: decided.replacement } : {}) } : {}),
    })
  }
  return items
}

export interface ResolveInput {
  chatId: string
  item: { key: string; kind: MadeUpKind; value: string; label?: string; needId?: string }
  action: "confirm" | "replace" | "keep"
  replacement?: string
}

function labelOfKind(kind: MadeUpKind): string {
  switch (kind) {
    case "email":
      return tm("srvMisc.preview.passportLabel.email")
    case "year":
      return tm("srvMisc.preview.passportLabel.year")
    case "price":
      return tm("srvMisc.preview.passportLabel.price")
    case "name":
      return tm("srvMisc.preview.passportLabel.name")
    case "phone":
      return tm("srvMisc.preview.passportLabel.phone")
    case "handle":
      return tm("srvMisc.preview.passportLabel.handle")
    case "link":
      return tm("srvMisc.preview.passportLabel.link")
    case "address":
      return tm("srvMisc.preview.passportLabel.address")
    default:
      return tm("srvMisc.preview.passportLabel.fact")
  }
}

/** The owner's decision on one item. Confirmed and replaced values go into the passport. */
export function resolveItem(input: ResolveInput): { passport: Passport } | null {
  const projectId = projectOfChat(input.chatId)
  if (!projectId) return null
  let passport = getPassport(projectId)
  const field = input.item.needId ? (loadNeeds()[input.item.needId]?.field ?? "extra") : fieldForKind(input.item.kind)
  const label = input.item.label ?? labelOfKind(input.item.kind)
  if (input.action === "confirm") {
    passport = applyFact(passport, field, input.item.value, label)
    mark(input.chatId, input.item.key, "confirmed")
  } else if (input.action === "replace") {
    const real = (input.replacement ?? "").trim()
    if (!real) return null
    passport = applyFact(passport, field, real, label)
    mark(input.chatId, input.item.key, "replaced", real.slice(0, 500))
  } else {
    mark(input.chatId, input.item.key, "kept")
  }
  setJson(passportKey(projectId), passport)
  if (input.item.needId) {
    const needs = loadNeeds()
    const need = needs[input.item.needId]
    if (need && need.status !== "answered") {
      needs[need.id] = { ...need, status: input.action === "keep" ? "stub" : "answered", ...(input.action === "replace" ? { answer: input.replacement } : {}) }
      saveNeeds(needs)
    }
  }
  return { passport }
}

// ---------------------------------------------------------------------------------------------- the agents' side

/** The passport section of a chat's instructions, or "" when the chat has no project. Never throws. */
export function passportSectionForChat(chatId: string | undefined, provider: string): string {
  if (!chatId || process.env.GORA_PASSPORT_GUIDE === "0") return ""
  try {
    const projectId = projectOfChat(chatId)
    if (!projectId) return ""
    return passportGuide(getPassport(projectId), { compact: provider.startsWith("openai") || provider === "local" })
  } catch {
    return ""
  }
}

export const passportToolShape = {
  action: z.enum(["read", "need"]).describe("read: the project's passport (facts you may use). need: declare a real-world fact you need that the passport lacks."),
  // i18n-ignore: pattern or text for the model, not interface text
  what: z.string().max(PASSPORT_NEED_MAX.what).optional().describe('need: what is missing, short, e.g. "телефон для подвала"'),
  // i18n-ignore: pattern or text for the model, not interface text
  placeholder: z.string().max(PASSPORT_NEED_MAX.placeholder).optional().describe("need: the clearly marked placeholder you put in the work, e.g. [ТЕЛЕФОН: уточнить]"),
  where: z.string().max(PASSPORT_NEED_MAX.where).optional().describe("need: where it stands (file and place)"),
  field: z.enum(PASSPORT_FIELDS).optional().describe("need: the passport field it belongs to, if one fits (phone, address, links, hours, name, ...)"),
}
const passportInput = z.object(passportToolShape)

export const PASSPORT_TOOL_DESCRIPTION =
  "The project's passport: verified facts about the owner's business (name, address, phone, hours, links, tone, about). action=read returns it. action=need declares a real-world fact you need that is missing (what, placeholder, where): the owner is asked in the project feed and the answer is sent to this chat; keep working with the placeholder, do not wait. Never invent such facts."

/** The `passport` tool; never throws. */
export function runPassportTool(rawArgs: unknown, context: { chatId: string }): Record<string, unknown> {
  const parsed = passportInput.safeParse(rawArgs ?? {})
  if (!parsed.success) return { ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ") }
  const args = parsed.data
  const projectId = projectOfChat(context.chatId)
  if (!projectId) return { ok: false, error: "This chat has no project, so there is no passport." }
  if (args.action === "read") {
    const passport = getPassport(projectId)
    return { ok: true, facts: passportLines(passport), passport: Object.fromEntries(PASSPORT_FIELDS.map((field) => [field, passport[field]])) }
  }
  if (!args.what?.trim()) return { ok: false, error: "need requires `what` (what is missing)." }
  const need = declareNeed(context.chatId, { what: args.what, placeholder: args.placeholder ?? "", where: args.where, field: args.field ?? null })
  if (!need) return { ok: false, error: "Could not record the need." }
  return { ok: true, needId: need.id, instruction: "Recorded. The owner will be asked. Keep the clearly marked placeholder in the work, continue with the rest, and mention it in your final message. Do not wait for the answer." }
}
