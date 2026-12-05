/**
 * «Паспорт» проекта: the facts about the owner's business that agents must not invent (name, address, phone, hours,
 * links, how to address people, «о нас», extra facts), the real-world facts an agent made up in a version, and the
 * questions an agent raises when it needs a fact the passport lacks. Wire types and the pure rules shared by the
 * server and the screens. No sentences for the owner here: codes, values and the instructions for the model.
 */

export const PASSPORT_FIELDS = ["name", "address", "phone", "hours", "links", "tone", "about", "extra"] as const
export type PassportField = (typeof PASSPORT_FIELDS)[number]

export type Passport = Record<PassportField, string> & { updatedAt: number }

export const PASSPORT_FIELD_MAX = 4000

export function emptyPassport(): Passport {
  return { name: "", address: "", phone: "", hours: "", links: "", tone: "", about: "", extra: "", updatedAt: 0 }
}

export function normalizePassport(raw: unknown): Passport {
  const result = emptyPassport()
  if (raw && typeof raw === "object") {
    const source = raw as Record<string, unknown>
    for (const field of PASSPORT_FIELDS) {
      const value = source[field]
      if (typeof value === "string") result[field] = value.slice(0, PASSPORT_FIELD_MAX)
    }
    if (typeof source.updatedAt === "number") result.updatedAt = source.updatedAt
  }
  return result
}

export function passportIsEmpty(passport: Passport): boolean {
  return PASSPORT_FIELDS.every((field) => passport[field].trim() === "")
}

export type MadeUpKind = "phone" | "email" | "link" | "handle" | "address" | "year" | "price" | "name" | "other"
export type MadeUpSource = "scan" | "declared"
export type MadeUpResolution = "confirmed" | "replaced" | "kept"

export interface MadeUpItem {
  /** Stable key: `scan:<normalized value>` or `need:<id>`. */
  key: string
  kind: MadeUpKind
  /** The value as it stands in the version (a placeholder for a declared need). */
  value: string
  source: MadeUpSource
  /** A declared need: what is missing and where the placeholder stands. */
  label?: string
  where?: string
  needId?: string
  /** Set once the owner decided. */
  resolution?: MadeUpResolution
  /** The real value the owner gave for «Заменить». */
  replacement?: string
}

/** A need an agent declared: «Нужен телефон для подвала». */
export interface PassportNeed {
  id: string
  projectId: string
  chatId: string
  /** What is missing, in the agent's words (e.g. "телефон для подвала"). */
  what: string
  placeholder: string
  where: string
  field: PassportField | null
  createdAt: number
  status: "open" | "answered" | "stub"
  answer?: string
}

export interface PassportQuestionView {
  id: string
  chatId: string
  chatName: string
  what: string
  placeholder: string
  where: string
  createdAt: number
}

/** The passport field a made-up kind belongs in (the rest go into the free-form extra facts). */
export function fieldForKind(kind: MadeUpKind): PassportField {
  switch (kind) {
    case "phone":
      return "phone"
    case "address":
      return "address"
    case "link":
    case "handle":
      return "links"
    default:
      return "extra"
  }
}

/** Put a confirmed or replaced value into the passport: single-value fields are filled when empty, the rest append a line. */
export function applyFact(passport: Passport, field: PassportField, value: string, label?: string, now = Date.now()): Passport {
  const clean = value.trim().slice(0, 500)
  if (!clean) return passport
  const next = { ...passport, updatedAt: now }
  const single = field === "name" || field === "phone" || field === "address" || field === "hours" || field === "tone" || field === "about"
  const line = field === "extra" && label ? `${label}: ${clean}` : clean
  if (single && next[field].trim() === "") {
    next[field] = clean
    return next
  }
  if (normalizeText(next[field]).includes(normalizeText(clean))) return next
  next[field] = (next[field].trim() ? `${next[field].trimEnd()}\n` : "") + line
  next[field] = next[field].slice(0, PASSPORT_FIELD_MAX)
  return next
}

export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim()
}

const digitsOf = (text: string) => text.replace(/\D/g, "")

/** The key part of a value: phones compare by digits, the rest by lower-cased text without trailing punctuation. */
export function normalizeValue(kind: MadeUpKind, value: string): string {
  if (kind === "phone") {
    const digits = digitsOf(value)
    return digits.length >= 10 ? digits.slice(-10) : digits
  }
  return value.toLowerCase().replace(/[\s.,;:!?)»"']+$/g, "").replace(/^[(«"']+/g, "").replace(/\s+/g, " ").trim()
}

/** Whether the passport text already holds this value. */
export function passportHas(passport: Passport, kind: MadeUpKind, value: string): boolean {
  const target = normalizeValue(kind, value)
  if (!target) return true
  const text = PASSPORT_FIELDS.map((field) => passport[field]).join("\n")
  if (kind === "phone") {
    const digits = digitsOf(text)
    return digits.includes(target)
  }
  return normalizeText(text).includes(target)
}

// ---------------------------------------------------------------------------------------------------- the scan

const FIRST_NAMES =
  // i18n-ignore: pattern or text for the model, not interface text
  "Александр|Алексей|Анастасия|Анна|Андрей|Антон|Артём|Артем|Борис|Вадим|Валентина|Валерия|Василий|Виктор|Виктория|Виталий|Владимир|Галина|Георгий|Григорий|Дарья|Денис|Дмитрий|Евгений|Евгения|Екатерина|Елена|Елизавета|Иван|Игорь|Илья|Ирина|Кирилл|Константин|Ксения|Лариса|Леонид|Людмила|Максим|Марина|Мария|Михаил|Надежда|Наталья|Николай|Олег|Ольга|Павел|Пётр|Петр|Роман|Светлана|Сергей|Татьяна|Юлия|Юрий|Ярослав|John|Mary|Michael|Anna|Maria|David|James|Robert|Sarah|Emma|Olivia|Daniel|Peter|Paul|Alex|Alexander|Elena|Oleg|Ivan|Sergey"
// i18n-ignore: pattern or text for the model, not interface text
const ROLE_WORDS = "шеф-повар|шеф|пекарь|кондитер|основатель|основательница|владелец|владелица|директор|повар|мастер|булочник|founder|owner|chef|baker|head baker|director|manager"
  .split("|")
  .flatMap((word) => [word, word[0]!.toUpperCase() + word.slice(1)])
  .join("|")

interface Pattern {
  kind: MadeUpKind
  regex: RegExp
  /** Which capture group holds the value (default: the whole match). */
  group?: number
}

// i18n-ignore: pattern or text for the model, not interface text
const STREET = "(?:ул\\.?|улица|пр-т|пр\\.|проспект|пер\\.|переулок|наб\\.|набережная|бульвар|б-р|шоссе|пл\\.|площадь)"

const PATTERNS: Pattern[] = [
  { kind: "email", regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
  { kind: "link", regex: /https?:\/\/[^\s"'<>)\]}]+/g },
  { kind: "link", regex: /(?<![\w@/.-])(?:www\.)?(?:instagram|facebook|vk|t|telegram|wa|youtube|tiktok|twitter|x)\.(?:com|me|ru)\/[A-Za-z0-9_.\-/]+/gi },
  { kind: "handle", regex: /(?<![\w@./-])@[A-Za-z][A-Za-z0-9_.]{2,31}(?![\w@/-]|\.[A-Za-z]{2,})/g },
  { kind: "phone", regex: /(?<![\w.-])\+?\d[\d\s().-]{8,18}\d(?![\w-])/g },
  // i18n-ignore: pattern or text for the model, not interface text
  { kind: "address", regex: new RegExp(`${STREET}\\s+[А-ЯЁA-Z][\\wА-Яа-яЁё.-]*(?:\\s+[А-ЯЁA-Z][\\wА-Яа-яЁё.-]*)?,?\\s*(?:д\\.?\\s*)?\\d+[А-Яа-яA-Za-z]?(?:\\s*[/-]\\s*\\d+)?`, "gi") },
  { kind: "address", regex: /\b\d{1,5}\s+[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)?\s+(?:Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Boulevard|Blvd|Drive|Dr)\b\.?/g },
  // i18n-ignore: pattern or text for the model, not interface text
  { kind: "year", regex: /(?:\b(?:since|est\.?|established|founded(?:\s+in)?|opened(?:\s+in)?)\s+|(?:^|[^\wА-Яа-яЁё])(?:с|С|основан[а-я]*(?:\s+в)?|открыт[а-я]*(?:\s+в)?|работаем\s+с|печём\s+с)\s+)((?:19|20)\d{2})(?:\s*(?:года|г\.|году))?/giu, group: 0 },
  // i18n-ignore: pattern or text for the model, not interface text
  { kind: "price", regex: /(?:[$€₽]\s?\d[\d\s.,]*\d|\d[\d\s.,]*\d?\s?(?:₽|руб\.?|р\.|\$|€|USD|EUR|RUB)(?![\wА-Яа-я]))/gi },
  // i18n-ignore: pattern or text for the model, not interface text
  { kind: "name", regex: new RegExp(`(?:${ROLE_WORDS})\\s*[:—–-]?\\s+((?:[А-ЯЁ][а-яё]+|[A-Z][a-z]+)(?:\\s+(?:[А-ЯЁ][а-яё]+|[A-Z][a-z]+))?)`, "g"), group: 1 },
  // i18n-ignore: pattern or text for the model, not interface text
  { kind: "name", regex: new RegExp(`(?<![А-Яа-яЁёA-Za-z])((?:${FIRST_NAMES})\\s+(?:[А-ЯЁ][а-яё]{2,}(?:ов|ова|ев|ева|ин|ина|ский|ская|ко|юк|ич|ук|ых)|[A-Z][a-z]{2,}))(?![А-Яа-яЁёA-Za-z])`, "g"), group: 1 },
]

/** Hosts of tools and standards that are never a fact about the owner's business. */
const INFRA_HOSTS = [
  "localhost", "127.0.0.1", "0.0.0.0", "example.com", "example.org", "w3.org", "schema.org", "googleapis.com", "gstatic.com",
  "google.com/maps", "cdnjs.cloudflare.com", "cdn.jsdelivr.net", "unpkg.com", "jsdelivr.net", "fonts.", "github.com/", "npmjs.com", "mozilla.org",
]
const ASSET_EXT = /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|map|json)(?:[?#].*)?$/i

function isInfra(kind: MadeUpKind, value: string): boolean {
  if (kind !== "link" && kind !== "email") return false
  const lower = value.toLowerCase()
  if (kind === "email") return /@(?:example\.(?:com|org)|localhost)$/.test(lower) || lower.endsWith("@2x.png")
  return INFRA_HOSTS.some((host) => lower.includes(host)) || ASSET_EXT.test(lower)
}

/**
 * Whether a found value still passes the current checks. Cards keep what an older scan found; reading them through
 * this drops the values today's rules know to be code (colours, package scopes, at-rules).
 */
export function isPlausibleScan(item: Pick<MadeUpItem, "kind" | "value">): boolean {
  return plausible(item.kind, item.value) && !isInfra(item.kind, item.value)
}

function plausible(kind: MadeUpKind, value: string): boolean {
  if (kind === "phone") {
    const digits = digitsOf(value)
    if (digits.length < 10 || digits.length > 15) return false
    // dates, ranges, coordinates and ids: a phone has few separators types and no letters
    if (/^(?:19|20)\d{2}[-./]\d{2}[-./]\d{2}/.test(value.trim())) return false
    if (/^\d+\.\d+\.\d+/.test(value.trim())) return false
    // decimals (CSS colours like oklch(0.985 0.002 247), coordinates, sizes): a phone never has «0.9»-style fractions
    if (/(?:^|[\s(])\d\.\d/.test(value.trim())) return false
    if (/^0+$/.test(digits) || /^(\d)\1+$/.test(digits)) return false
    return true
  }
  if (kind === "price") return /\d/.test(value) && digitsOf(value).replace(/^0+/, "").length > 0
  // CSS at-rules, JSDoc tags and package scopes are code, not a social handle.
  if (kind === "handle") return !/^@(?:media|import|font-face|keyframes|charset|supports|container|layer|apply|tailwind|param|returns|type|todo|ts-|vitest|babel|custom|theme|utility|variant|source|plugin|config|reference|property|view-transition|starting-style|scope|page|namespace|counter-style|font-feature-values|document|screen|responsive|variants|fontsource|types|radix-ui|tanstack|vitejs|vite|emotion|mui|headlessui|heroicons|next|nuxt|sveltejs|angular|storybook|testing-library|playwright|eslint|prettier|swc|esbuild|rollup|webpack|deprecated|example|see|link|default|override|internal|public|private|throws|since)\b/i.test(value)
  return true
}

const MAX_ITEMS = 40

/**
 * The real-world facts in a text of added lines that look like facts about the business: phones, e-mails, links, handles,
 * addresses, years, prices and people's names. A plain scan, no model. Duplicates by normalized value collapse.
 */
export function scanMadeUp(addedText: string): MadeUpItem[] {
  const found = new Map<string, MadeUpItem>()
  const claimed: Array<[number, number]> = []
  const overlaps = (start: number, end: number) => claimed.some(([a, b]) => start < b && end > a)
  for (const pattern of PATTERNS) {
    for (const match of addedText.matchAll(pattern.regex)) {
      const raw = match[pattern.group ?? 0] ?? match[0]
      if (!raw) continue
      const value = raw.trim().replace(/[\s.,;:!?)»"']+$/g, "")
      const start = (match.index ?? 0) + (match[0].indexOf(raw) >= 0 ? match[0].indexOf(raw) : 0)
      const end = start + raw.length
      if (!value || !plausible(pattern.kind, value) || isInfra(pattern.kind, value)) continue
      // A longer fact already claimed this stretch (a link holds its handle, an e-mail holds its host)
      if (overlaps(start, end)) continue
      const normalized = normalizeValue(pattern.kind, value)
      if (!normalized) continue
      const key = `scan:${pattern.kind}:${normalized}`
      const known = found.get(key)
      if (!known) found.set(key, { key, kind: pattern.kind, value: value.slice(0, 200), source: "scan" })
      else if (value.length > known.value.length) known.value = value.slice(0, 200)
      claimed.push([start, end])
      if (found.size >= MAX_ITEMS) return [...found.values()]
    }
  }
  return [...found.values()]
}

// ---------------------------------------------------------------------------------------------- the agents' side

export const PASSPORT_TOOL_NAME = "passport"

/** The lines of the passport as an agent reads them (empty fields are left out). */
export function passportLines(passport: Passport): string[] {
  const labels: Record<PassportField, string> = {
    name: "Name",
    address: "Address",
    phone: "Phone",
    hours: "Opening hours",
    links: "Links and handles",
    tone: "How to address people",
    about: "About",
    extra: "Other facts",
  }
  return PASSPORT_FIELDS.filter((field) => passport[field].trim() !== "").map((field) => {
    const value = passport[field].trim()
    return value.includes("\n") ? `- ${labels[field]}:\n${value.split("\n").map((line) => `    ${line}`).join("\n")}` : `- ${labels[field]}: ${value}`
  })
}

// i18n-ignore: instructions for the model
/** The section of an agent's instructions: the facts, and the rule against inventing real-world facts. */
export function passportGuide(passport: Passport, options: { compact?: boolean } = {}): string {
  const lines = passportLines(passport)
  const facts = lines.length > 0 ? lines.join("\n") : "- (nothing is filled in yet)"
  const rule = options.compact
    // i18n-ignore: pattern or text for the model, not interface text
    ? `Rule: use only these facts. Never invent a phone, e-mail, link, handle, address, year, price or person's name. If you need one that is not here, write a clearly marked placeholder (like [ТЕЛЕФОН: уточнить]) and call the \`${PASSPORT_TOOL_NAME}\` tool with action "need" (what, placeholder, where). Do not wait for the answer, keep working.`
    // i18n-ignore: pattern or text for the model, not interface text
    : `Rule: use these facts as they are. If your work needs a real-world fact that is not listed (a phone number, e-mail, link or social handle, street address, year, price, a person's name, opening hours), do NOT invent it silently and do not copy one from an example. Put a clearly marked placeholder in the work (for example [ТЕЛЕФОН: уточнить]) and declare it with the \`${PASSPORT_TOOL_NAME}\` tool: action "need" with what is missing, the placeholder you used and where it stands (file and place). The owner is asked in the project's feed; do not wait for the answer, finish the rest of the work. Action "read" returns the current passport (it can have changed since this prompt). Mention each placeholder in your final message.`
  return `# Passport of this project (facts about the owner's business)\n${facts}\n\n${rule}`
}

export const PASSPORT_NEED_MAX = { what: 160, placeholder: 160, where: 240 }
