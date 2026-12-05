/** Text replacement inside OOXML paragraphs (docx w:p/w:t, pptx a:p/a:t) that survives text split over several runs. */
import { OfficeError } from "./limits"
import { escapeXml, unescapeXml } from "./xml"

const SEP = "\uFFFC"

/** Lower-cases without changing the string length (toLowerCase turns some characters, e.g. "İ", into two). */
function foldCase(text: string): string {
  let out = ""
  for (const ch of text) { const lower = ch.toLowerCase(); out += lower.length === ch.length ? lower : ch }
  return out
}

export interface ReplaceResult { xml: string; count: number }

/**
 * A match that spans runs is written into the first run it touches (that run's formatting wins); the matched
 * remainder of the following runs is removed. Matches never cross paragraphs, and a tab or line break between
 * runs is a separator that no search text matches (so "ab" does not match "a<tab>b" and the tab is kept).
 * Limitation: a paragraph nested in a text box ends the outer paragraph's span at the inner closing tag, so a
 * phrase split across that boundary is not found.
 */
export function replaceInParagraphs(xml: string, kind: "w" | "a", find: string, replacement: string, options: { all?: boolean; matchCase?: boolean } = {}): ReplaceResult {
  if (!find) throw new OfficeError("find must not be empty")
  const paraRe = new RegExp(`<${kind}:p(?=[ >])[\\s\\S]*?<\\/${kind}:p>`, "g")
  const tRe = new RegExp(`<${kind}:t(?=[ >])([^>]*)>([^<]*)<\\/${kind}:t>`, "g")
  const all = options.all !== false
  const insensitive = options.matchCase === false
  const needle = insensitive ? foldCase(find) : find
  if (needle.includes(SEP)) throw new OfficeError("find must not contain the object replacement character")
  const sepRe = new RegExp(`<${kind}:t(?=[ >])([^>]*)>([^<]*)<\\/${kind}:t>|<${kind}:(?:tab|br|cr)(?=[ />])[^>]*\\/>`, "g")
  let count = 0
  const out = xml.replace(paraRe, (para) => {
    if (!all && count > 0) return para
    const ts: Array<{ attrs: string; text: string }> = []
    let joined = ""
    const owner: number[] = []
    const firstRun = para.search(new RegExp(`<${kind}:r[ >]`))
    for (const m of para.matchAll(sepRe)) {
      if (m[2] === undefined) { // tab / break: only inside runs (paragraph properties list tab stops too)
        if (firstRun >= 0 && (m.index ?? 0) >= firstRun) { joined += SEP; owner.push(-1) }
        continue
      }
      const text = unescapeXml(m[2])
      ts.push({ attrs: m[1] ?? "", text })
      joined += text
      for (let k = 0; k < text.length; k++) owner.push(ts.length - 1)
    }
    if (!ts.length) return para
    const hay = insensitive ? foldCase(joined) : joined
    if (!hay.includes(needle)) return para
    const texts = ts.map(() => "")
    let paraCount = 0
    for (let p = 0; p < joined.length;) {
      if (hay.startsWith(needle, p) && (all || count + paraCount === 0)) {
        texts[owner[p]!] += replacement
        p += needle.length
        paraCount++
      } else { if (owner[p]! >= 0) texts[owner[p]!] += joined[p]; p++ }
    }
    count += paraCount
    let i = 0
    return para.replace(tRe, (_m, attrs: string) => {
      const text = texts[i++]!
      const a = /xml:space=/.test(attrs) ? attrs : `${attrs} xml:space="preserve"`
      return `<${kind}:t${a}>${escapeXml(text)}</${kind}:t>`
    })
  })
  return { xml: out, count }
}

/** Top-level `<tag …>…</tag>` spans of a fragment (nested ones are inside their parent's span). */
export function topSpans(xml: string, tag: string): Array<{ start: number; end: number }> {
  const re = new RegExp(`<${tag}(?=[ >/])[^>]*?(\\/?)>|<\\/${tag}>`, "g")
  const spans: Array<{ start: number; end: number }> = []
  let depth = 0, start = 0
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[0].startsWith("</")) { depth--; if (depth === 0) spans.push({ start, end: m.index + m[0].length }); if (depth < 0) depth = 0 }
    else if (m[1] === "/") { if (depth === 0) spans.push({ start: m.index, end: m.index + m[0].length }) }
    else { if (depth === 0) start = m.index; depth++ }
  }
  return spans
}
