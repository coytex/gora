/**
 * Matching key for a person's name, so one person is not stored once per
 * spelling or grammatical case: «Лианна», «Лиана», «Лианой», «Лиану» share a key.
 *
 * Lowercase, ё/э → е, letters only, doubled letters collapsed, and one Russian
 * case ending stripped from each Cyrillic word while at least three letters remain.
 */
// i18n-ignore: Russian case endings and letters for name matching, not shown
const RU_CASE_ENDINGS = ["ами", "ями", "ой", "ей", "ою", "ею", "ом", "ем", "ам", "ям", "ах", "ях", "а", "я", "у", "ю", "е", "ы", "и", "о"]
const MIN_STEM = 3

function stemWord(word: string): string {
  // i18n-ignore: Russian case endings and letters for name matching, not shown
  if (!/^[а-я]+$/.test(word)) return word
  for (const ending of RU_CASE_ENDINGS) {
    if (word.endsWith(ending) && word.length - ending.length >= MIN_STEM) return word.slice(0, -ending.length)
  }
  return word
}

export function personNameKey(name: string): string {
  return name
    .toLowerCase()
    // i18n-ignore: Russian case endings and letters for name matching, not shown
    .replace(/ё/g, "е")
    // i18n-ignore: Russian case endings and letters for name matching, not shown
    .replace(/э/g, "е")
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
    .map((word) => stemWord(word.replace(/(\p{L})\1+/gu, "$1")))
    .join(" ")
}

/** The candidate whose name or one of its aliases names the same person (an exact name wins). */
export function findByPersonName<T>(candidates: readonly T[], name: string, namesOf: (candidate: T) => string[]): T | null {
  const trimmed = name.trim()
  const key = personNameKey(trimmed)
  if (!key) return null
  return (
    candidates.find((candidate) => namesOf(candidate)[0] === trimmed) ??
    candidates.find((candidate) => namesOf(candidate).some((alias) => personNameKey(alias) === key)) ??
    null
  )
}
