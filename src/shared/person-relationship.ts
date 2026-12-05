import { z } from "zod"
import { translateRu } from "./i18n/default-translate"
import type { Translate } from "./i18n"

/**
 * Canonical people.relationship values.
 * Kept in sync with Hub repair/import (self / romantic / ex) plus
 * family|friend|work|other from the original People UI.
 */
export const RELATIONSHIP_VALUES = [
  "self",
  "romantic",
  "ex",
  "family",
  "friend",
  "work",
  "other",
] as const

export type Relationship = (typeof RELATIONSHIP_VALUES)[number]

export const relationshipSchema = z.enum(RELATIONSHIP_VALUES)

export function isRelationship(value: unknown): value is Relationship {
  return (
    typeof value === "string" &&
    (RELATIONSHIP_VALUES as readonly string[]).includes(value)
  )
}

/** Map unknown/legacy strings to a known relationship; unknown → other. */
export function normalizeRelationship(
  value: string | null | undefined,
): Relationship {
  if (isRelationship(value)) return value
  return "other"
}

export function relationshipLabel(value: string, t: Translate = translateRu): string {
  if (!value) return t("shared.relationship.misc")
  return isRelationship(value) ? t(`shared.relationship.${value === "other" ? "misc" : value}`) : value.charAt(0).toUpperCase() + value.slice(1)
}
