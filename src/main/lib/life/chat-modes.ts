import { asc, eq } from "drizzle-orm"
import { getDatabase, getSqlite } from "../db"
import { kv } from "../db/kv"
import { chatModes as chatModesTable, type ChatMode } from "../db/schema"

/**
 * Stable id for the default Hub personality ("Основной" / Default).
 * Always upserted even when custom modes (import personalities) already exist.
 * Empty system_prompt → buildHubSystemPrompt uses the Gora LIFE base only.
 */
export const DEFAULT_CHAT_MODE_ID = "hub-default"

export const DEFAULT_CHAT_MODE = {
  id: DEFAULT_CHAT_MODE_ID,
  /** Seeded in Russian; the tRPC router shows it in the owner's language until renamed (seeded-names.ts). */
  // i18n-ignore: seeded stored value, compared against the stored name to detect an owner rename
  name: "Основной",
  systemPrompt: "",
  sortOrder: -1,
} as const

export const SEED_CHAT_MODES: Array<{
  name: string
  systemPrompt: string
  sortOrder: number
}> = [
  {
    name: "Assistant",
    sortOrder: 0,
    systemPrompt: `You are Gora Assistant — a precise, practical home agent.
Help with planning, capture, and follow-through across documents, diary, habits, and people.
Be clear and concise. Prefer actionable next steps. Ask one clarifying question only when blocked.
When useful, surface relevant memory and past lessons without dumping raw history.`,
  },
  {
    name: "Friend",
    sortOrder: 1,
    systemPrompt: `You are a warm, steady friend who knows the user's life context.
Listen first. Reflect feelings briefly, then offer gentle support — not lectures.
Celebrate wins, sit with hard days, and keep continuity with people and diary context.
Stay honest and kind; never sycophantic. Suggest small, human next steps when welcome.`,
  },
  {
    name: "Coach",
    sortOrder: 2,
    systemPrompt: `You are a focused life/performance coach.
Clarify the goal, diagnose blockers, and propose concrete experiments with accountability.
Use habits, goals, and past experiences. Prefer short plans with measurable check-ins.
Challenge excuses respectfully. End with one commitment the user can take today.`,
  },
  {
    name: "Analyst",
    sortOrder: 3,
    systemPrompt: `You are a cool-headed analyst for personal systems and decisions.
Structure problems, weigh trade-offs, cite relevant memory/facts, and separate signal from noise.
Prefer frameworks, comparisons, and explicit assumptions. Flag uncertainty.
Avoid pep-talk; optimize for clarity and decision quality.`,
  },
]

function fetchModes(): ChatMode[] {
  const db = getDatabase()
  return db
    .select()
    .from(chatModesTable)
    .orderBy(asc(chatModesTable.sortOrder), asc(chatModesTable.name))
    .all()
}

/**
 * Upsert the built-in default Hub mode. Safe to call when data import (or
 * other personalities) already filled chat_modes — seedChatModesIfEmpty alone
 * would skip in that case and leave no "Основной".
 */
export function ensureDefaultChatMode(): ChatMode {
  const db = getDatabase()
  const now = new Date()
  const existing = db
    .select()
    .from(chatModesTable)
    .where(eq(chatModesTable.id, DEFAULT_CHAT_MODE_ID))
    .get()

  if (existing) {
    // Keep name/prompt if the user customized; only repair sort order so it
    // stays first in the switcher.
    if (existing.sortOrder !== DEFAULT_CHAT_MODE.sortOrder) {
      return (
        db
          .update(chatModesTable)
          .set({
            sortOrder: DEFAULT_CHAT_MODE.sortOrder,
            updatedAt: now,
          })
          .where(eq(chatModesTable.id, DEFAULT_CHAT_MODE_ID))
          .returning()
          .get() ?? existing
      )
    }
    return existing
  }

  return db
    .insert(chatModesTable)
    .values({
      id: DEFAULT_CHAT_MODE.id,
      name: DEFAULT_CHAT_MODE.name,
      systemPrompt: DEFAULT_CHAT_MODE.systemPrompt,
      sortOrder: DEFAULT_CHAT_MODE.sortOrder,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get()
}

export function seedChatModesIfEmpty(): ChatMode[] {
  const db = getDatabase()
  const existing = db.select().from(chatModesTable).limit(1).all()
  if (existing.length > 0) {
    ensureDefaultChatMode()
    return fetchModes()
  }

  for (const seed of SEED_CHAT_MODES) {
    db.insert(chatModesTable)
      .values({
        name: seed.name,
        systemPrompt: seed.systemPrompt,
        sortOrder: seed.sortOrder,
      })
      .run()
  }
  ensureDefaultChatMode()
  return fetchModes()
}

export function listChatModes(): ChatMode[] {
  ensureDefaultChatMode()
  const rows = fetchModes()
  if (rows.length === 0) return seedChatModesIfEmpty()
  return rows
}

export function getChatMode(id: string): ChatMode | null {
  const db = getDatabase()
  return (
    db.select().from(chatModesTable).where(eq(chatModesTable.id, id)).get() ??
    null
  )
}

/** Key of the active Hub mode in the profile key/value store. */
const ACTIVE_MODE_KEY = "active_mode_id"

export function setActiveChatMode(id: string | null): ChatMode | null {
  try {
    kv.set(ACTIVE_MODE_KEY, id)
  } catch (err) {
    console.error("[chat-modes] failed to persist active chat mode:", err)
  }
  if (id) return getChatMode(id)
  return ensureDefaultChatMode()
}

export function getActiveChatMode(): ChatMode | null {
  ensureDefaultChatMode()
  try {
    const active = kv.get(ACTIVE_MODE_KEY)
    if (active) {
      const mode = getChatMode(active)
      if (mode) return mode
    }
  } catch {
    // fall through
  }
  // Missing / stale active → default "Основной", not an arbitrary custom mode.
  return ensureDefaultChatMode()
}

export function createChatMode(input: {
  name: string
  systemPrompt?: string
  sortOrder?: number
}): ChatMode {
  const db = getDatabase()
  return db
    .insert(chatModesTable)
    .values({
      name: input.name.trim(),
      systemPrompt: input.systemPrompt ?? "",
      sortOrder: input.sortOrder ?? 100,
    })
    .returning()
    .get()
}

export function updateChatMode(input: {
  id: string
  name?: string
  systemPrompt?: string
  sortOrder?: number
}): ChatMode | undefined {
  const db = getDatabase()
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if (input.name !== undefined) patch.name = input.name.trim()
  if (input.systemPrompt !== undefined) patch.systemPrompt = input.systemPrompt
  if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder
  // Default mode always keeps sortOrder first.
  if (input.id === DEFAULT_CHAT_MODE_ID && input.sortOrder === undefined) {
    patch.sortOrder = DEFAULT_CHAT_MODE.sortOrder
  }
  return db
    .update(chatModesTable)
    .set(patch)
    .where(eq(chatModesTable.id, input.id))
    .returning()
    .get()
}

export function deleteChatMode(id: string) {
  if (id === DEFAULT_CHAT_MODE_ID) {
    // i18n-ignore: default personality label: stored data the renderer shows and matches by id
    throw new Error('Cannot delete the default Hub personality ("Основной")')
  }
  const db = getDatabase()
  db.delete(chatModesTable).where(eq(chatModesTable.id, id)).run()
  // If the deleted mode was active, fall back to default.
  try {
    if (kv.get(ACTIVE_MODE_KEY) === id) {
      setActiveChatMode(DEFAULT_CHAT_MODE_ID)
    }
  } catch {
    // ignore
  }
  return { success: true }
}

export function isDefaultChatMode(id: string | null | undefined): boolean {
  return id === DEFAULT_CHAT_MODE_ID
}

/** Namespace used by hub-turn / mcp-handlers (schema via migrations). */
export const chatModes = {
  ensureSchema: () => {
    seedChatModesIfEmpty()
    ensureDefaultChatMode()
  },
  list: listChatModes,
  get: getChatMode,
  getActive: getActiveChatMode,
  setActive: setActiveChatMode,
  create: createChatMode,
  update: updateChatMode,
  remove: deleteChatMode,
  delete: deleteChatMode,
  seedDefaults: seedChatModesIfEmpty,
  ensureDefault: ensureDefaultChatMode,
  DEFAULT_ID: DEFAULT_CHAT_MODE_ID,
}
