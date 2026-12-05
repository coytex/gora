/**
 * Replaces secret values (and their common encodings) with `[secret:NAME]`.
 * Values shorter than 8 characters are ignored (too many false positives).
 */
export interface RedactEntry {
  name: string
  value: string
}

export interface StreamRedactor {
  push(chunk: string): string
  flush(): string
}

export interface Redactor {
  redact(s: string): string
  redactDeep<T>(v: T): T
  stream(): StreamRedactor
  /** Longest variant, the hold-back window for streams. */
  readonly maxVariantLen: number
  readonly size: number
}

const MIN_LEN = 8

function b64(buf: Buffer): string {
  return buf.toString("base64")
}

/** Base64 renderings of `value` embedded at any of the three byte alignments. */
function base64Variants(value: string): string[] {
  const data = Buffer.from(value, "utf8")
  const out = new Set<string>()
  const full = b64(data)
  out.add(full)
  out.add(full.replace(/=+$/, ""))
  for (let k = 0; k < 3; k++) {
    const buf = Buffer.concat([Buffer.alloc(k, 0x78), data])
    const enc = b64(buf).replace(/=+$/, "")
    const skip = k === 0 ? 0 : k === 1 ? 2 : 3
    const take = Math.floor((buf.length * 8) / 6)
    const slice = enc.slice(skip, take)
    if (slice.length >= MIN_LEN) out.add(slice)
  }
  for (const v of [...out]) {
    out.add(v.replace(/\+/g, "-").replace(/\//g, "_"))
  }
  return [...out].filter(v => v.length >= MIN_LEN)
}

function variantsOf(value: string): string[] {
  const out = new Set<string>([value])
  const uri = encodeURIComponent(value)
  out.add(uri)
  out.add(uri.replace(/%20/g, "+"))
  const json = JSON.stringify(value).slice(1, -1)
  out.add(json)
  for (const v of base64Variants(value)) out.add(v)
  return [...out]
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const NOOP: Redactor = {
  redact: s => s,
  redactDeep: v => v,
  stream: () => ({ push: c => c, flush: () => "" }),
  maxVariantLen: 0,
  size: 0,
}

export function createRedactor(entries: RedactEntry[]): Redactor {
  const usable = entries.filter(e => e.value.length >= MIN_LEN)
  if (usable.length === 0) return NOOP
  const byVariant = new Map<string, string>()
  // Longest secrets first so a value that contains another is attributed to itself.
  for (const e of [...usable].sort((a, b) => b.value.length - a.value.length)) {
    for (const v of variantsOf(e.value)) if (!byVariant.has(v)) byVariant.set(v, e.name)
  }
  const variants = [...byVariant.keys()].sort((a, b) => b.length - a.length)
  const maxVariantLen = variants[0]!.length
  const source = variants.map(escapeRe).join("|")
  const label = (m: string) => `[secret:${byVariant.get(m) ?? "SECRET"}]`

  const redact = (s: string): string => {
    if (!s) return s
    return s.replace(new RegExp(source, "g"), label)
  }

  const redactDeep = <T,>(v: T): T => walk(v, 0) as T
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return redact(v)
    if (depth > 60 || v === null || typeof v !== "object") return v
    if (Array.isArray(v)) return v.map(x => walk(x, depth + 1))
    const proto = Object.getPrototypeOf(v)
    if (proto !== Object.prototype && proto !== null) return v
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, depth + 1)
    return out
  }

  const stream = (): StreamRedactor => {
    let buf = ""
    return {
      push(chunk: string): string {
        buf += chunk
        let cut = Math.max(0, buf.length - (maxVariantLen - 1))
        // A match that straddles the cut must stay in the buffer whole.
        const re = new RegExp(source, "g")
        for (let m = re.exec(buf); m; m = re.exec(buf)) {
          if (m.index < cut && m.index + m[0].length > cut) cut = m.index
          if (m.index >= cut) break
        }
        const emit = buf.slice(0, cut)
        buf = buf.slice(cut)
        return redact(emit)
      },
      flush(): string {
        const out = redact(buf)
        buf = ""
        return out
      },
    }
  }

  return { redact, redactDeep, stream, maxVariantLen, size: usable.length }
}
