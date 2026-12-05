/**
 * The YAML subset `.gora/checks.yaml` needs, without a dependency: block maps and lists (nested by indent), inline
 * `[a, b]` lists and `{ k: v }` maps, quoted and plain scalars, `|` / `>` block scalars, `#` comments.
 * Anchors, tags, multi-document files and multi-line flow collections are not supported (a line that cannot be read throws).
 */
type Value = string | number | boolean | null | Value[] | { [key: string]: Value }

interface Line { indent: number; text: string; no: number; raw: string }

function stripComment(text: string): string {
  let quote: string | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (quote) { if (ch === quote && text[i - 1] !== "\\") quote = null; continue }
    if (ch === '"' || ch === "'") { if (i === 0 || /[\s:,\[{(-]/.test(text[i - 1]!)) quote = ch; continue }
    if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]!))) return text.slice(0, i)
  }
  return text
}

function scalar(text: string): Value {
  const t = text.trim()
  if (t === "" || t === "~" || t === "null") return null
  if (t === "true") return true
  if (t === "false") return false
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  if ((t.startsWith('"') && t.endsWith('"') && t.length >= 2)) {
    try { return JSON.parse(t) as string } catch { return t.slice(1, -1) }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) return t.slice(1, -1).replace(/''/g, "'")
  return t
}

/** Split on top-level commas (outside quotes and brackets). */
function splitFlat(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote: string | null = null
  let from = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (quote) { if (ch === quote && text[i - 1] !== "\\") quote = null; continue }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === "[" || ch === "{") depth += 1
    else if (ch === "]" || ch === "}") depth -= 1
    else if (ch === "," && depth === 0) { out.push(text.slice(from, i)); from = i + 1 }
  }
  out.push(text.slice(from))
  return out.map((s) => s.trim()).filter((s, i, all) => s !== "" || i < all.length - 1)
}

function keyOf(text: string): { key: string; rest: string } | null {
  let quote: string | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === ":" && (i === text.length - 1 || text[i + 1] === " ")) {
      const key = scalar(text.slice(0, i))
      return { key: String(key), rest: text.slice(i + 1).trim() }
    }
    if (ch === "[" || ch === "{") return null
  }
  return null
}

function inline(text: string, no: number): Value {
  const t = text.trim()
  if (t.startsWith("[")) {
    if (!t.endsWith("]")) throw new Error(`yaml line ${no}: unterminated [ list (multi-line flow lists are not supported)`)
    const inner = t.slice(1, -1).trim()
    return inner === "" ? [] : splitFlat(inner).map((item) => inline(item, no))
  }
  if (t.startsWith("{")) {
    if (!t.endsWith("}")) throw new Error(`yaml line ${no}: unterminated { map`)
    const inner = t.slice(1, -1).trim()
    const map: { [key: string]: Value } = {}
    for (const part of inner === "" ? [] : splitFlat(inner)) {
      const pair = keyOf(part.endsWith(":") ? `${part} ` : part)
      if (!pair) throw new Error(`yaml line ${no}: cannot read "${part}"`)
      map[pair.key] = inline(pair.rest, no)
    }
    return map
  }
  return scalar(t)
}

export function parseYamlLite(source: string): Value {
  const raw = source.replace(/\r\n?/g, "\n").split("\n")
  const lines: Line[] = []
  raw.forEach((line, i) => {
    if (/^\t/.test(line)) throw new Error(`yaml line ${i + 1}: tabs cannot indent`)
    const text = stripComment(line).replace(/\s+$/, "")
    if (text.trim() === "" || text.trim() === "---") return
    lines.push({ indent: text.length - text.trimStart().length, text: text.trimStart(), no: i + 1, raw: line })
  })
  let pos = 0

  const block = (_indent: number): Value => {
    const first = lines[pos]
    if (!first) return null
    return first.text.startsWith("- ") || first.text === "-" ? list(first.indent) : map(first.indent)
  }

  const blockScalar = (parentIndent: number, folded: boolean, rawStart: number): string => {
    const out: string[] = []
    let base = -1
    for (let i = rawStart; i < raw.length; i += 1) {
      const line = raw[i]!
      if (line.trim() === "") { out.push(""); continue }
      const ind = line.length - line.trimStart().length
      if (ind <= parentIndent) break
      if (base < 0) base = ind
      out.push(line.slice(Math.min(base, ind)))
    }
    while (lines[pos] && lines[pos]!.no - 1 >= rawStart && lines[pos]!.indent > parentIndent) pos += 1
    while (out.length && out[out.length - 1] === "") out.pop()
    return folded ? out.join(" ").replace(/ {2,}/g, " ") : out.join("\n")
  }

  const valueAfter = (rest: string, parentIndent: number, no: number): Value => {
    if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") return blockScalar(parentIndent, rest.startsWith(">"), no)
    if (rest !== "") return inline(rest, no)
    const next = lines[pos]
    if (next && next.indent > parentIndent) return block(next.indent)
    return null
  }

  const map = (indent: number): Value => {
    const out: { [key: string]: Value } = {}
    while (pos < lines.length) {
      const line = lines[pos]!
      if (line.indent < indent) break
      if (line.indent > indent) throw new Error(`yaml line ${line.no}: unexpected indent`)
      if (line.text.startsWith("- ")) break
      const pair = keyOf(line.text)
      if (!pair) throw new Error(`yaml line ${line.no}: expected "key: value"`)
      pos += 1
      // a list under a key may sit at the same indent as the key
      const next = lines[pos]
      if (pair.rest === "" && next && next.indent === indent && next.text.startsWith("- ")) out[pair.key] = list(indent)
      else out[pair.key] = valueAfter(pair.rest, indent, line.no)
    }
    return out
  }

  const list = (indent: number): Value => {
    const out: Value[] = []
    while (pos < lines.length) {
      const line = lines[pos]!
      if (line.indent !== indent || !(line.text.startsWith("- ") || line.text === "-")) break
      const rest = line.text === "-" ? "" : line.text.slice(2).trim()
      pos += 1
      if (rest === "") { out.push(block(indent + 1)); continue }
      const pair = keyOf(rest)
      if (pair && !rest.startsWith("[") && !rest.startsWith("{")) {
        // `- key: value` opens a map whose further keys are indented to the key's column
        const column = indent + (line.text.length - line.text.slice(2).trimStart().length)
        const item: { [key: string]: Value } = {}
        item[pair.key] = valueAfter(pair.rest, column, line.no)
        const more = lines[pos]
        if (more && more.indent === column && !more.text.startsWith("- ")) Object.assign(item, map(column) as object)
        out.push(item)
      } else out.push(inline(rest, line.no))
    }
    return out
  }

  if (!lines.length) return null
  const result = block(lines[0]!.indent)
  if (pos < lines.length) throw new Error(`yaml line ${lines[pos]!.no}: cannot read this line`)
  return result
}
