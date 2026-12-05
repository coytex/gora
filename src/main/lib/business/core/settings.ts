/**
 * Settings of one Telegram Business connection (what the owner configures in Settings → Телеграм-бот, or with
 * /business). Server-local, stored as JSON on the connection row. Everything is validated and clamped here, so the
 * rest of the feature can trust the shape.
 */
import { z } from "zod"

export const BUSINESS_MODES = ["leads", "away", "always"] as const
export type BusinessMode = (typeof BUSINESS_MODES)[number]

export const MAX_INSTRUCTION_CHARS = 2000
export const MAX_KNOWLEDGE_CHARS = 8000
export const MAX_LIST_IDS = 200

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

export const handlerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("hub") }),
  z.object({ kind: z.literal("agent"), slug: z.string().min(1).max(60) }),
  z.object({ kind: z.literal("model"), provider: z.string().min(1).max(120), model: z.string().max(200).nullable() }),
])
export type BusinessHandler = z.infer<typeof handlerSchema>

export const scheduleSchema = z.object({
  /** 0 = Sunday … 6 = Saturday. */
  days: z.array(z.number().int().min(0).max(6)).max(7),
  from: hhmm,
  to: hhmm,
  /** IANA name, e.g. "Europe/Moscow". */
  timezone: z.string().min(1).max(64),
})
export type BusinessSchedule = z.infer<typeof scheduleSchema>

export const awaySchema = z.object({
  /** The owner has not written in any chat of the connection for this many minutes (null: not a condition). A message that arrives sooner is answered once this has passed. */
  idleMinutes: z.number().int().min(1).max(10_080).nullable(),
  /** Working hours: the agent answers OUTSIDE them (null: not a condition). */
  schedule: scheduleSchema.nullable(),
  /** How idle and schedule combine when both are set. */
  combine: z.enum(["any", "all"]),
  /** The manual «I'm offline» switch: on means the agent answers whatever the conditions say. */
  manualOffline: z.boolean(),
})
export type BusinessAway = z.infer<typeof awaySchema>

/** Telegram customer ids are numbers; WhatsApp ones are a phone number (wa_id) or a business-scoped user id such as US.1349…. */
export const TELEGRAM_ID = /^\d{1,20}$/
export const WHATSAPP_ID = /^[A-Za-z0-9._-]{1,160}$/

export function makeSettingsSchema(idPattern: RegExp) {
  const idList = z.array(z.string().regex(idPattern)).max(MAX_LIST_IDS)
  return z.object({
  enabled: z.boolean(),
  handler: handlerSchema,
  mode: z.enum(BUSINESS_MODES),
  away: awaySchema,
  instruction: z.string().max(MAX_INSTRUCTION_CHARS),
  knowledge: z.string().max(MAX_KNOWLEDGE_CHARS),
  /** Customers (Telegram user ids) the agent never answers. */
  denyIds: idList,
  /** When not empty: only these customers are answered. */
  allowIds: idList,
  replyDelaySec: z.number().int().min(0).max(300),
  /** The agent writes a draft, the owner approves it in his private bot chat. */
  draftMode: z.boolean(),
  /** How long the agent stays quiet in a chat after the owner wrote there himself (or took it over). */
  takeoverPauseMinutes: z.number().int().min(1).max(10_080),
  /** Stored customer messages older than this are deleted. */
  retentionDays: z.number().int().min(1).max(365),
  })
}
export const businessSettingsSchema = makeSettingsSchema(TELEGRAM_ID)
export type BusinessSettings = z.infer<typeof businessSettingsSchema>

export const DEFAULT_BUSINESS_SETTINGS: BusinessSettings = {
  // Off until the owner has written an instruction: a fresh connection never talks to customers by itself.
  enabled: false,
  handler: { kind: "hub" },
  mode: "leads",
  away: { idleMinutes: 30, schedule: null, combine: "any", manualOffline: false },
  instruction: "",
  knowledge: "",
  denyIds: [],
  allowIds: [],
  replyDelaySec: 8,
  draftMode: false,
  takeoverPauseMinutes: 120,
  retentionDays: 30,
}

export const businessSettingsPatchSchema = businessSettingsSchema.partial()
/** The same settings for WhatsApp customers (wider ids). */
export const whatsappSettingsSchema = makeSettingsSchema(WHATSAPP_ID)
export const whatsappSettingsPatchSchema = whatsappSettingsSchema.partial()
export type BusinessSettingsPatch = z.infer<typeof businessSettingsPatchSchema>

/** Stored JSON (possibly from an older version, or damaged) -> valid settings: unknown fields are dropped, bad ones fall back. */
export function normalizeSettings(raw: unknown, schema: typeof businessSettingsSchema = businessSettingsSchema): BusinessSettings {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const merged: Record<string, unknown> = { ...DEFAULT_BUSINESS_SETTINGS }
  for (const key of Object.keys(DEFAULT_BUSINESS_SETTINGS) as Array<keyof BusinessSettings>) {
    if (!(key in source)) continue
    const field = schema.shape[key].safeParse(source[key])
    if (field.success) merged[key] = field.data
  }
  return merged as BusinessSettings
}

/** Applies a validated patch; ids are de-duplicated. Throws (ZodError) on an invalid result. */
export function applyPatch(current: BusinessSettings, patch: BusinessSettingsPatch, schema: typeof businessSettingsSchema = businessSettingsSchema): BusinessSettings {
  const next = { ...current, ...patch }
  const unique = (ids: string[]) => [...new Set(ids)]
  return schema.parse({ ...next, denyIds: unique(next.denyIds), allowIds: unique(next.allowIds) })
}
