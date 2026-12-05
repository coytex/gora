/**
 * Names the app seeds into the database (the default Hub mode, the default
 * spaces). They are stored in the language they were created in, so they are
 * translated when read: while the stored value is still the seeded default the
 * owner sees it in the current language, and once they rename it their name wins.
 */
import { tm, tmIn } from "./i18n"
import { catalogs } from "../../shared/i18n/catalogs"
import type { Locale } from "../../shared/i18n"

type SeedKey = "hubMode" | "diarySpace" | "notesSpace" | "notesSpaceDescription"

const KEY_BY_ID: Record<string, { name: SeedKey; description?: SeedKey }> = {
  "hub-default": { name: "hubMode" },
  "diary-default": { name: "diarySpace" },
  "notes-default": { name: "notesSpace", description: "notesSpaceDescription" },
}

/** True when `stored` is the seeded text for `key` in any language (an owner's own text never is). */
function isSeeded(key: SeedKey, stored: string | null | undefined): boolean {
  if (stored == null) return false
  return (Object.keys(catalogs) as Locale[]).some((locale) => tmIn(locale, `seededNames.${key}`) === stored)
}

type Named = { id: string; name: string; description?: string | null }

/** Row with its seeded default name (and description) shown in the current language. */
export function localizeSeeded<T extends Named>(row: T): T
export function localizeSeeded<T extends Named>(row: T | null | undefined): T | null | undefined
export function localizeSeeded<T extends Named>(row: T | null | undefined): T | null | undefined {
  if (!row) return row
  const keys = KEY_BY_ID[row.id]
  if (!keys) return row
  const next = { ...row }
  if (isSeeded(keys.name, row.name)) next.name = tm(`seededNames.${keys.name}`)
  if (keys.description && isSeeded(keys.description, row.description)) next.description = tm(`seededNames.${keys.description}`)
  return next
}
