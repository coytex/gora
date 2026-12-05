/**
 * A small YAML reader for the files the unit detector reads (docker-compose, pnpm-workspace): block maps and lists,
 * quoted and plain scalars, inline `[a, b]` / `{a: b}`, `|` and `>` blocks. No anchors, tags or multi-document files.
 * It exists because no YAML parser is a dependency of the app; anything it does not understand reads as a string.
 */

interface Line { indent: number; text: string }

function stripComment(s: string): string {
  let quote: string | null = null
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (quote) { if (c === quote) quote = null; continue }
    if (c === '"' || c === "'") { if (i === 0 || /[\s:[{,-]/.test(s[i - 1]!)) quote = c; continue }
    if (c === "#" && (i === 0 || /\s/.test(s[i - 1]!))) return s.slice(0, i)
  }
  return s
}

function scalar(raw: string): unknown {
  const s = raw.trim()
  if (s === "" || s === "~" || s === "null") return null
  if (s === "true") return true
  if (s === "false") return false
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s)
  if ((s.startsWith('"') && s.endsWith('"') && s.length >= 2)) return s.slice(1, -1).replace(/\\(["\\])/g, "$1")
  if ((s.startsWith("'") && s.endsWith("'") && s.length >= 2)) return s.slice(1, -1).replace(/''/g, "'")
  if (s.startsWith("[") || s.startsWith("{")) return flow(s)
  return s
}

/** Splits `a, b, [c, d]` at top-level commas. */
function splitTop(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote: string | null = null
  let cur = ""
  for (const c of s) {
    if (quote) { cur += c; if (c === quote) quote = null; continue }
    if (c === '"' || c === "'") { quote = c; cur += c; continue }
    if (c === "[" || c === "{") depth++
    if (c === "]" || c === "}") depth--
    if (c === "," && depth === 0) { out.push(cur); cur = ""; continue }
    cur += c
  }
  if (cur.trim()) out.push(cur)
  return out
}

function keyValue(s: string): { key: string; rest: string } | null {
  const m = /^("[^"]*"|'[^']*'|[^\s"'#[{][^:]*?)\s*:(?:\s+(.*)|$)/.exec(s)
  if (!m) return null
  const key = String(scalar(m[1]!) ?? "")
  return { key, rest: (m[2] ?? "").trim() }
}

function flow(s: string): unknown {
  const t = s.trim()
  if (t.startsWith("[") && t.endsWith("]")) return splitTop(t.slice(1, -1)).map((x) => scalar(x))
  if (t.startsWith("{") && t.endsWith("}")) {
    const out: Record<string, unknown> = {}
    for (const part of splitTop(t.slice(1, -1))) { const kv = keyValue(part.trim()); if (kv) out[kv.key] = scalar(kv.rest) }
    return out
  }
  return t
}

export function parseYaml(text: string): unknown {
  const lines: Line[] = []
  for (const raw of text.replace(/\t/g, "  ").split(/\r?\n/)) {
    if (/^(---|\.\.\.)\s*$/.test(raw)) continue
    const body = stripComment(raw).replace(/\s+$/, "")
    if (!body.trim()) continue
    lines.push({ indent: body.length - body.trimStart().length, text: body.trimStart() })
  }
  let i = 0

  /** The text of a `|` or `>` block that follows a line of indent `indent`. */
  const blockText = (indent: number): string => {
    const parts: string[] = []
    while (i < lines.length && lines[i]!.indent > indent) parts.push(lines[i++]!.text)
    return parts.join("\n")
  }

  function block(indent: number): unknown {
    const first = lines[i]
    if (!first) return null
    return first.text.startsWith("- ") || first.text === "-" ? list(first.indent) : map(first.indent)
  }

  function value(rest: string, indent: number): unknown {
    if (rest === "") {
      const next = lines[i]
      if (next && (next.indent > indent || (next.indent === indent && (next.text.startsWith("- ") || next.text === "-")))) return block(next.indent)
      return null
    }
    if (/^[|>][+-]?$/.test(rest)) return blockText(indent)
    return scalar(rest)
  }

  function list(indent: number): unknown[] {
    const out: unknown[] = []
    while (i < lines.length && lines[i]!.indent === indent && (lines[i]!.text.startsWith("- ") || lines[i]!.text === "-")) {
      const line = lines[i]!
      const rest = line.text.slice(1).trimStart()
      if (rest === "") { i++; out.push(value("", indent)); continue }
      const offset = line.text.length - rest.length
      if (keyValue(rest) && !rest.startsWith("[") && !rest.startsWith("{") && !/^("[^"]*"|'[^']*')$/.test(rest)) {
        // "- key: v" opens a map whose later keys sit at the column of "key"
        lines[i] = { indent: indent + offset, text: rest }
        out.push(map(indent + offset))
      } else { i++; out.push(scalar(rest)) }
    }
    return out
  }

  function map(indent: number): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    while (i < lines.length && lines[i]!.indent === indent && !(lines[i]!.text.startsWith("- ") || lines[i]!.text === "-")) {
      const kv = keyValue(lines[i]!.text)
      i++
      if (!kv) continue
      out[kv.key] = value(kv.rest, indent)
    }
    return out
  }

  return lines.length === 0 ? null : block(lines[0]!.indent)
}
