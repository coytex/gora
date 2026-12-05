/**
 * Simple pluralization utility for count-based text formatting
 *
 * @param count - The number to determine singular/plural
 * @param singular - The singular form of the word
 * @param plural - Optional custom plural form. If not provided, adds 's' to singular
 * @returns The appropriate singular or plural form
 *
 * @example
 * pluralize(1, "agent") // "agent"
 * pluralize(2, "agent") // "agents"
 * pluralize(1, "subchat", "subchats") // "subchat"
 * pluralize(5, "subchat", "subchats") // "subchats"
 */
export function pluralize(
  count: number,
  singular: string,
  plural?: string,
): string {
  return count === 1 ? singular : plural || `${singular}s`
}

/**
 * Russian plural form: pluralRu(3, ["файл", "файла", "файлов"]) → "файла"
 */
export function pluralRu(count: number, forms: [string, string, string]): string {
  const abs = Math.abs(count) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return forms[2]
  if (last > 1 && last < 5) return forms[1]
  if (last === 1) return forms[0]
  return forms[2]
}

/** "3 файла" — count followed by its Russian plural form */
export function countRu(count: number, forms: [string, string, string]): string {
  return `${count} ${pluralRu(count, forms)}`
}
