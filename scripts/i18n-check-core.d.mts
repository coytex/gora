export type Flat = Record<string, string | { other: string; [form: string]: string }>
export interface LocaleReport {
  locale: string
  total: number
  translated: number
  missing: string[]
  extra: string[]
  placeholders: string[]
  plurals: string[]
  untranslated: string[]
  platform: string[]
}
export function isPlural(value: unknown): boolean
export function flatten(catalog: unknown, prefix?: string, out?: Flat): Flat
export function placeholdersOf(value: unknown): string[]
export function pluralCategories(tag: string): string[]
export function compareLocale(input: { locale: string; tag: string; flat: Flat; en: Flat; ru: Flat }): LocaleReport
export function compareSources(ru: Flat, en: Flat): { onlyRu: string[]; onlyEn: string[]; placeholders: string[] }
export function unusedKeys(keys: string[], srcDir: string): string[]
export function sortedByNamespace(flat: Flat, namespaces: readonly string[]): Flat
