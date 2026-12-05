import { z } from "zod"

/** Contact channel: phone / email / social. */
export const contactChannelSchema = z.object({
  label: z.string().optional(),
  value: z.string().min(1),
})

export type ContactChannel = z.infer<typeof contactChannelSchema>

export const socialChannelSchema = z.object({
  network: z.string().min(1), // telegram | instagram | twitter | vk | linkedin | other
  handle: z.string().min(1),
  url: z.string().optional(),
  label: z.string().optional(),
})

export type SocialChannel = z.infer<typeof socialChannelSchema>

export const ADDRESS_KINDS = ["home", "work", "other"] as const
export type AddressKind = (typeof ADDRESS_KINDS)[number]

export const addressSchema = z.object({
  kind: z.enum(ADDRESS_KINDS).default("other"),
  label: z.string().optional(),
  line: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  note: z.string().optional(),
})

export type PersonAddress = z.infer<typeof addressSchema>

export const workInfoSchema = z.object({
  title: z.string().optional(),
  company: z.string().optional(),
  note: z.string().optional(),
})

export type WorkInfo = z.infer<typeof workInfoSchema>

/**
 * Structured dossier profile (JSON on people.profile).
 * Dossier section labels (basic identity, geography,
 * profession) but first-class CRM fields for Hub + UI.
 */
export const personProfileSchema = z.object({
  aliases: z.array(z.string()).optional(),
  birthday: z.string().optional(), // YYYY-MM-DD or freeform
  ageNote: z.string().optional(),
  phones: z.array(contactChannelSchema).optional(),
  emails: z.array(contactChannelSchema).optional(),
  socials: z.array(socialChannelSchema).optional(),
  addresses: z.array(addressSchema).optional(),
  work: workInfoSchema.optional(),
  education: z.string().optional(),
  livingSituation: z.string().optional(),
  geography: z.string().optional(),
  bio: z.string().optional(),
  /** Never suggest this person on the Today home («Не предлагать на главной»). */
  hideFromHome: z.boolean().optional(),
})

export type PersonProfile = z.infer<typeof personProfileSchema>

export const EMPTY_PERSON_PROFILE: PersonProfile = {}

/** Person↔person link types (first-class CRM edges). */
export const PERSON_LINK_RELATIONS = [
  "parent",
  "child",
  "sibling",
  "partner",
  "ex",
  "friend",
  "colleague",
  "relative",
  "acquaintance",
  "other",
] as const

export type PersonLinkRelation = (typeof PERSON_LINK_RELATIONS)[number]

export const personLinkRelationSchema = z.enum(PERSON_LINK_RELATIONS)

export function isPersonLinkRelation(
  value: unknown,
): value is PersonLinkRelation {
  return (
    typeof value === "string" &&
    (PERSON_LINK_RELATIONS as readonly string[]).includes(value)
  )
}

export function normalizePersonLinkRelation(
  value: string | null | undefined,
): PersonLinkRelation {
  if (isPersonLinkRelation(value)) return value
  return "other"
}

export function personLinkRelationLabel(value: string): string {
  switch (normalizePersonLinkRelation(value)) {
    case "parent":
      return "Parent"
    case "child":
      return "Child"
    case "sibling":
      return "Sibling"
    case "partner":
      return "Partner"
    case "ex":
      return "Ex"
    case "friend":
      return "Friend"
    case "colleague":
      return "Colleague"
    case "relative":
      return "Relative"
    case "acquaintance":
      return "Acquaintance"
    default:
      return "Related"
  }
}

/** Map CRM link → memory_edges.relation (+ optional edge note). */
export function linkRelationToMemory(relation: PersonLinkRelation): {
  relation: string
  note: string
} {
  switch (relation) {
    case "parent":
      return { relation: "parent_of", note: "parent" }
    case "child":
      return { relation: "child_of", note: "child" }
    default:
      return { relation: "related", note: relation }
  }
}

export function parsePersonProfile(
  raw: string | PersonProfile | null | undefined,
): PersonProfile {
  if (!raw) return { ...EMPTY_PERSON_PROFILE }
  if (typeof raw === "object") {
    const parsed = personProfileSchema.safeParse(raw)
    return parsed.success ? parsed.data : { ...EMPTY_PERSON_PROFILE }
  }
  try {
    const json = JSON.parse(raw)
    const parsed = personProfileSchema.safeParse(json)
    return parsed.success ? parsed.data : { ...EMPTY_PERSON_PROFILE }
  } catch {
    return { ...EMPTY_PERSON_PROFILE }
  }
}

export function stringifyPersonProfile(profile: PersonProfile): string {
  const parsed = personProfileSchema.safeParse(profile)
  return JSON.stringify(parsed.success ? parsed.data : {})
}

/** Primary email/phone for legacy people.email / people.phone columns. */
export function primaryEmail(profile: PersonProfile): string | null {
  const v = profile.emails?.[0]?.value?.trim()
  return v || null
}

export function primaryPhone(profile: PersonProfile): string | null {
  const v = profile.phones?.[0]?.value?.trim()
  return v || null
}

/** Merge partial profile patch into existing (arrays replace when provided). */
export function mergePersonProfile(
  current: PersonProfile,
  patch: Partial<PersonProfile>,
): PersonProfile {
  const merged = { ...current, ...patch }
  const parsed = personProfileSchema.safeParse(merged)
  return parsed.success ? parsed.data : current
}

/**
 * Light backfill: if profile phones/emails empty, seed from legacy columns
 * and crude notes patterns (Telegram @handle).
 */
export function seedProfileFromLegacy(input: {
  email?: string | null
  phone?: string | null
  notes?: string | null
  profile?: PersonProfile
}): PersonProfile {
  const profile = { ...(input.profile ?? {}) }
  if ((!profile.emails || profile.emails.length === 0) && input.email?.trim()) {
    profile.emails = [{ value: input.email.trim(), label: "primary" }]
  }
  if ((!profile.phones || profile.phones.length === 0) && input.phone?.trim()) {
    profile.phones = [{ value: input.phone.trim(), label: "primary" }]
  }
  if ((!profile.socials || profile.socials.length === 0) && input.notes) {
    const tg = input.notes.match(/(?:telegram|tg)\s*[:：]?\s*@?([A-Za-z0-9_]{3,})/i)
      ?? input.notes.match(/@([A-Za-z0-9_]{4,})\b/)
    if (tg?.[1]) {
      profile.socials = [{ network: "telegram", handle: `@${tg[1]}` }]
    }
  }
  return profile
}
