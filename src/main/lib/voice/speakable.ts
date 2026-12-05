/**
 * Text → something a TTS engine reads well: no markdown, code, tables, links
 * or emoji; currency, percents and dates spelled the way a person says them.
 * Plain digits stay digits (the neural engines read them with correct case).
 */

// i18n-ignore: text read aloud by the TTS engine, in the language of the content
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"]

function plural(value: string, one: string, few: string, many: string): string {
  const n = Math.abs(Math.trunc(Number(value.replace(/[\s ]/g, "").replace(",", "."))))
  if (/[.,]\d/.test(value)) return few // 2,5 рубля
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}

const NUMBER = String.raw`\d{1,3}(?:[\s ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`

const CURRENCIES: Array<{ symbols: string; forms: [string, string, string] }> = [
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  { symbols: "₽|руб\\.?|р\\.", forms: ["рубль", "рубля", "рублей"] },
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  { symbols: "\\$|USD", forms: ["доллар", "доллара", "долларов"] },
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  { symbols: "€|EUR", forms: ["евро", "евро", "евро"] },
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  { symbols: "£|GBP", forms: ["фунт", "фунта", "фунтов"] },
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  { symbols: "₸|KZT", forms: ["тенге", "тенге", "тенге"] },
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  { symbols: "֏|AMD", forms: ["драм", "драма", "драмов"] },
]

export function toSpeakable(input: string, maxChars = 4000): string {
  let text = input.replace(/\r\n?/g, "\n")
  // English-practice tags: the words stay, the tags are never read out.
  text = text.replace(/<\/?(?:en|lang|repeat)\b[^>]*>/gi, "")
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  text = text.replace(/```[\s\S]*?```/g, " (фрагмент кода опущен) ")
  text = text.replace(/`([^`\n]+)`/g, "$1")
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
  text = text.replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  text = text.replace(/https?:\/\/\S+/g, "ссылка")
  // Tables: drop separator rows, read cells as a list.
  text = text.replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, "")
  text = text.replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_m, row: string) => `${row.split("|").map((c) => c.trim()).filter(Boolean).join(", ")}.`)
  text = text.replace(/^[ \t]{0,3}#{1,6}\s+(.+)$/gm, "$1.")
  text = text.replace(/^[ \t]*>[ \t]?/gm, "")
  text = text.replace(/^[ \t]*(?:[-*+•]|\d+[.)])\s+/gm, "")
  text = text.replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, "$1$2")
  text = text.replace(/~~(.+?)~~/g, "$1")
  text = text.replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "")
  text = text.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")

  // Dates: 2026-10-24 / 24.10.2026 → «24 октября 2026 года».
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  text = text.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, d) => (+mo >= 1 && +mo <= 12 ? `${+d} ${MONTHS[+mo - 1]} ${y} года` : m))
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  text = text.replace(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/g, (m, d, mo, y) => (+mo >= 1 && +mo <= 12 ? `${+d} ${MONTHS[+mo - 1]} ${y} года` : m))
  // Currency before or after the amount; amounts keep their digits.
  for (const { symbols, forms } of CURRENCIES) {
    text = text.replace(new RegExp(`(${NUMBER})\\s?(?:${symbols})(?![\\p{L}])`, "gu"), (_m, n: string) => `${n} ${plural(n, ...forms)}`)
    text = text.replace(new RegExp(`(?:${symbols})\\s?(${NUMBER})`, "gu"), (_m, n: string) => `${n} ${plural(n, ...forms)}`)
  }
  // i18n-ignore: text read aloud by the TTS engine, in the language of the content
  text = text.replace(new RegExp(`(${NUMBER})\\s?%`, "g"), (_m, n: string) => `${n} ${plural(n, "процент", "процента", "процентов")}`)
  text = text.replace(/\s+[–—]\s+/g, ", ")
  text = text.replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").replace(/ *\n */g, "\n").trim()
  if (text.length <= maxChars) return text
  const cut = text.slice(0, maxChars)
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf("\n"))
  return (end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut).trim()
}
