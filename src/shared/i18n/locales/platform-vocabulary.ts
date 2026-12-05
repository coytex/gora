/**
 * Platform wording. The language packs are written on and for the Mac («на этом Mac», «Показать в Finder»,
 * «⌘K»). Off the Mac the same key reads for the computer the app runs on: this table rewrites the Mac words of
 * a message, so every string follows without a copy per platform.
 *
 * Two mechanisms, both resolved by `createTranslator` when it is given a platform:
 *   1. A key can carry a platform variant: `reveal` and `reveal@win32` / `reveal@linux` / `reveal@other` (every
 *      platform but the Mac). The variant wins and is used as written.
 *   2. Otherwise the message is passed through the vocabulary below (Mac words) and `formatShortcutText`
 *      (⌘⇧K → Ctrl+Shift+K). Placeholders are filled afterwards, so a project called «Mac» is never rewritten.
 *
 * Only the renderer passes a platform. The server and the main process keep the packs as written.
 */
import type { Locale } from "../index"
import { formatShortcutText } from "../../platform-keys"

type NonMac = "win32" | "linux"
interface Rule { pattern: RegExp; to: string | Record<NonMac, string> }

/** A pattern for a word whose first letter may be upper or lower case: "этом" → /[Ээ]том/. */
const word = (w: string): string => `[${w[0]!.toUpperCase()}${w[0]!.toLowerCase()}]${w.slice(1)}`
const ruPrep = (words: string[]): string => `(?:${words.map(word).join("|")})`
const edge = (body: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, "gu")

const RU: Rule[] = [
  { pattern: edge(`(${ruPrep(["показать"])}) в Finder`), to: { win32: "$1 в Проводнике", linux: "$1 в папке" } },
  { pattern: edge(`(${ruPrep(["в", "на"])}) Finder`), to: { win32: "$1 Проводнике", linux: "$1 файловом менеджере" } },
  { pattern: edge(`(${ruPrep(["из"])}) Finder`), to: { win32: "$1 Проводника", linux: "$1 файлового менеджера" } },
  { pattern: edge("Finder"), to: { win32: "Проводник", linux: "файловый менеджер" } },
  { pattern: edge(`(${ruPrep(["этом", "вашем", "своём", "том"])}) Mac`), to: "$1 компьютере" },
  { pattern: edge(`(${ruPrep(["этого", "вашего", "своего"])}) Mac`), to: "$1 компьютера" },
  { pattern: edge(`(${ruPrep(["этому", "вашему", "своему"])}) Mac`), to: "$1 компьютеру" },
  { pattern: edge(`(${ruPrep(["этим", "вашим", "своим"])}) Mac`), to: "$1 компьютером" },
  { pattern: edge(`(${ruPrep(["этот", "ваш", "свой"])}) Mac`), to: "$1 компьютер" },
  { pattern: edge(`(${ruPrep(["на", "в", "о", "при"])}) Mac`), to: "$1 компьютере" },
  { pattern: edge(`(${ruPrep(["с", "со", "от", "из", "для", "без", "до", "у", "около"])}) Mac`), to: "$1 компьютера" },
  { pattern: edge(`(${ruPrep(["к"])}) Mac`), to: "$1 компьютеру" },
  { pattern: edge("Mac"), to: "компьютер" },
]

const EN: Rule[] = [
  { pattern: edge("(Show|Reveal|show|reveal) in Finder"), to: { win32: "$1 in Explorer", linux: "$1 in folder" } },
  { pattern: edge("(in|In) Finder"), to: { win32: "$1 Explorer", linux: "$1 the file manager" } },
  { pattern: edge("Finder"), to: { win32: "Explorer", linux: "file manager" } },
  { pattern: edge("(this|your|the|a|that|My|This|Your|The|A) Mac"), to: "$1 computer" },
  { pattern: edge("(on|from|to|with|of|for|at|On|From|To|With|Of|For|At) Mac"), to: "$1 the computer" },
  { pattern: edge("Mac"), to: "computer" },
]

/** Other languages carry their own `key@win32` / `key@other` variants (the shortcut glyphs are rewritten for every language). */
const RULES: Partial<Record<Locale, Rule[]>> = { ru: RU, en: EN }

/** A replacement that opens a sentence starts with a capital («Mac не в сети» → «Компьютер не в сети»). */
function matchCase(replaced: string, atSentenceStart: boolean): string {
  return atSentenceStart && replaced[0] === replaced[0]!.toLowerCase() ? replaced[0]!.toUpperCase() + replaced.slice(1) : replaced
}

/** The Mac words of a message, rewritten for Windows or Linux. Identity for the Mac and for an unknown platform. */
export function adaptToPlatform(locale: Locale, platform: string | undefined, text: string): string {
  if (platform !== "win32" && platform !== "linux") return text
  let out = text
  for (const rule of RULES[locale] ?? []) {
    const to = typeof rule.to === "string" ? rule.to : rule.to[platform]
    out = out.replace(rule.pattern, (match: string, ...args: unknown[]) => {
      const offset = args.find((arg): arg is number => typeof arg === "number") ?? 0
      const before = out.slice(0, offset).trimEnd()
      const atStart = before === "" || /[.!?«“"(]$/.test(before)
      const groups = args.filter((arg): arg is string => typeof arg === "string").slice(0, 9)
      const filled = to.replace(/\$(\d)/g, (_m, n: string) => groups[Number(n) - 1] ?? "")
      // a determiner keeps its own case («Этот Mac»); only a bare Mac / Finder opening a sentence needs the capital
      return matchCase(filled, atStart && /^[A-Z]/.test(match))
    })
  }
  return formatShortcutText(out, platform)
}
