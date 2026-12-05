/**
 * One way to read a search phrase for notes, memory and people: split into words,
 * fold Russian endings so «психолога» finds «психолог», and notice when the phrase
 * names a day («23.11», «21 ноября», «вчера») so the day itself is searched.
 */
import { dayBounds, shiftYmd, ymdInZone } from "./zoned-dates"

// i18n-ignore: filler words of Russian search phrases
const STOP = new Set(["и", "в", "во", "на", "с", "со", "к", "по", "о", "об", "про", "за", "из", "у", "от", "до", "для", "что", "как", "это", "мне", "мой", "моя", "моё", "мою", "мои", "найди", "найти", "покажи", "посмотри", "запись", "записи", "записей", "the", "a", "an", "of", "my", "find", "show"])

// i18n-ignore: month names as typed in Russian and English search phrases
const MONTHS: Array<[RegExp, number]> = [
  // i18n-ignore: Russian month names typed in a search
  [/^январ/, 1], [/^феврал/, 2], [/^март/, 3], [/^апрел/, 4], [/^ма[яй]/, 5], [/^июн/, 6], [/^июл/, 7], [/^август/, 8], [/^сентябр/, 9], [/^октябр/, 10], [/^ноябр/, 11], [/^декабр/, 12],
  // i18n-ignore: English month names typed in a search
  [/^jan/, 1], [/^feb/, 2], [/^mar/, 3], [/^apr/, 4], [/^may/, 5], [/^jun/, 6], [/^jul/, 7], [/^aug/, 8], [/^sep/, 9], [/^oct/, 10], [/^nov/, 11], [/^dec/, 12],
]

/** Light stem: Russian words lose their ending, so a query word matches other forms of the same word. */
export function stemWord(word: string): string {
  // i18n-ignore: regex over Russian user input
  if (!/^[а-яё]+$/.test(word)) return word
  if (word.length >= 6) return word.slice(0, word.length - 2)
  if (word.length === 5) return word.slice(0, 4)
  return word
}

export function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+(?:[.:][\p{N}]+)*/gu) ?? []).map((w) => w.replace(/[_%]/g, ""))
}

/** Search words (stemmed, filler removed, at most 12); filler stays only when nothing else is left. */
export function searchTokens(text: string): string[] {
  const words = wordsOf(text).filter((w) => w.length >= 2 || /\d/.test(w))
  const useful = words.filter((w) => !STOP.has(w))
  return [...new Set((useful.length ? useful : words).map(stemWord))].slice(0, 12)
}

export interface ParsedSearch {
  /** The words left after a date phrase is taken out. */
  tokens: string[]
  /** Calendar days (YYYY-MM-DD in the owner's zone) the phrase names, if any. */
  days: string[]
  /** Date text as written («23.11»), also matched literally in titles. */
  literals: string[]
}

// i18n-ignore: relative day words typed in Russian and English
const RELATIVE_DAY = /(?<![\p{L}])(позавчера|вчера|сегодня|yesterday|today)(?![\p{L}])/u

const pad = (n: number) => String(n).padStart(2, "0")

function validYmd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null
}

export function parseSearch(query: string, zone: string, now: Date = new Date()): ParsedSearch {
  let rest = query.toLowerCase()
  const today = ymdInZone(now.getTime(), zone)
  const days: string[] = []
  const literals: string[] = []
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    rest = rest.replace(re, (...args) => {
      const match = args.slice(0, -2) as unknown as RegExpMatchArray
      fn(match)
      return " "
    })
  }
  /** A day without a year is the latest such day that is not in the future. */
  const withYear = (m: number, d: number, y?: number) => {
    if (y !== undefined) return validYmd(y < 100 ? 2000 + y : y, m, d)
    const thisYear = Number(today.slice(0, 4))
    const here = validYmd(thisYear, m, d)
    return here && here > today ? validYmd(thisYear - 1, m, d) : here
  }
  take(/(\d{4})-(\d{2})-(\d{2})/, (m) => { const day = validYmd(+m[1]!, +m[2]!, +m[3]!); if (day) { days.push(day); literals.push(m[0]) } })
  take(/(?<![\d.])(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?!\d)/, (m) => {
    const day = withYear(+m[2]!, +m[1]!, m[3] ? +m[3] : undefined)
    if (day) { days.push(day); literals.push(m[3] ? `${pad(+m[1]!)}.${pad(+m[2]!)}.${m[3]}` : `${pad(+m[1]!)}.${pad(+m[2]!)}`) }
  })
  take(/(?<![\d.])(\d{1,2})\s+([\p{L}]{3,})(?:\s+(\d{4}))?/u, (m) => {
    const month = MONTHS.find(([re]) => re.test(m[2]!))?.[1]
    const day = month ? withYear(month, +m[1]!, m[3] ? +m[3] : undefined) : null
    if (day) days.push(day)
    else rest += ` ${m[0]}`
  })
  // i18n-ignore: relative day words typed in Russian and English
  take(RELATIVE_DAY, (m) => {
    const word = m[1]!
    // i18n-ignore: relative day words typed in Russian and English
    days.push(shiftYmd(today, word === "позавчера" ? -2 : /^(вчера|yesterday)$/.test(word) ? -1 : 0))
  })
  return { tokens: days.length ? searchTokens(rest).filter((t) => !/^\d{1,4}$/.test(t)) : searchTokens(query), days: [...new Set(days)], literals: [...new Set(literals)] }
}

/** [startMs, endMs] covering the given days (or a from/to range of days) in the owner's zone. */
export function dayRangeMs(zone: string, from?: string | null, to?: string | null): { startMs: number; endMs: number } | null {
  if (!from && !to) return null
  const first = from ?? to!
  const last = to ?? from!
  return { startMs: dayBounds(first, zone).startMs, endMs: dayBounds(last, zone).endMs }
}

export function daysRangeMs(zone: string, days: string[]): Array<{ startMs: number; endMs: number }> {
  return days.map((day) => dayBounds(day, zone))
}

/** `text` around the first of the words, as a one-line snippet. */
export function snippetAround(text: string, tokens: string[], max = 180): string {
  const flat = text.replace(/\s+/g, " ").trim()
  const lower = flat.toLowerCase()
  let at = -1
  for (const token of tokens) {
    at = lower.indexOf(token)
    if (at >= 0) break
  }
  const start = Math.max(0, at - 60)
  const piece = flat.slice(start, start + max)
  return `${start > 0 ? "…" : ""}${piece}${start + max < flat.length ? "…" : ""}`
}
