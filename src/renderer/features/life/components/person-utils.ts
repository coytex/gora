import {
  RELATIONSHIP_VALUES,
  normalizeRelationship as normalizeRelationshipShared,
  relationshipLabel,
  type Relationship,
} from "../../../../shared/person-relationship"
import { currentIntlLocale, translate } from "../../../lib/i18n"

export type { Relationship }
export { RELATIONSHIP_VALUES, relationshipLabel }
export type BoardCardType = "note" | "fact" | "task" | "link" | "media" | "memory_ref"
export type InteractionType = "call" | "meet" | "message" | "note"

export function parseTags(raw: string | string[] | null | undefined): string[] {
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw.filter((t): t is string => typeof t === "string")
  }
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === "string")
      : []
  } catch {
    return []
  }
}

export function parseTagsInput(value: string): string[] {
  return value
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
}

export function toDateInputValue(
  value: Date | string | number | null | undefined,
): string {
  if (value == null) return ""
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function dateInputToTimestamp(value: string): number | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const [y, m, d] = trimmed.split("-").map(Number)
  if (!y || !m || !d) return undefined
  const date = new Date(y, m - 1, d, 12, 0, 0, 0)
  if (Number.isNaN(date.getTime())) return undefined
  return date.getTime()
}

export function formatDate(
  value: Date | string | number | null | undefined,
): string {
  if (value == null) return ""
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return date.toLocaleDateString(currentIntlLocale(), {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
}

export function formatRelative(
  value: Date | string | number | null | undefined,
): string {
  if (value == null) return ""
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ""

  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMinutes = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMinutes / 60)
  const diffDays = Math.floor(diffHours / 24)

  if (diffMinutes < 1) return translate("life.relative.justNow")
  if (diffMinutes < 60) return translate("life.relative.minutesAgo", { count: diffMinutes })
  if (diffHours < 24) return translate("life.relative.hoursAgo", { count: diffHours })
  if (diffDays < 7) return translate("life.relative.daysAgo", { count: diffDays })
  return formatDate(date)
}

export function initials(name: string): string {
  // Letters only: "Дима (сосед)" gives "ДС", never "Д(" from the bracket.
  const parts = name
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}]/gu, ""))
    .filter(Boolean)
  if (parts.length === 0) return "?"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase()
}

export function normalizeRelationship(
  value: string | null | undefined,
): Relationship {
  return normalizeRelationshipShared(value)
}

export function isFollowUpDue(
  value: Date | string | number | null | undefined,
): boolean {
  if (value == null) return false
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return false
  const endOfToday = new Date()
  endOfToday.setHours(23, 59, 59, 999)
  return date.getTime() <= endOfToday.getTime()
}

export function boardTypeLabel(type: string): string {
  switch (type) {
    case "fact":
      return translate("life.boardType.fact")
    case "task":
      return translate("life.boardType.task")
    case "link":
      return translate("life.boardType.link")
    case "media":
      return translate("life.boardType.media")
    case "memory_ref":
      return translate("life.boardType.memory_ref")
    default:
      return translate("life.boardType.note")
  }
}

const LINK_RELATIONS = ["parent", "child", "sibling", "partner", "ex", "friend", "colleague", "relative", "acquaintance", "other"]

/** Label for a person↔person link relation, in the current language. */
export function linkRelationLabel(value: string): string {
  return translate(`life.linkRelation.${!LINK_RELATIONS.includes(value) || value === "other" ? "misc" : value}`)
}
