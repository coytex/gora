import { randomBytes } from "node:crypto"
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { tm } from "../../main/lib/i18n"
import { operationSchema, scopeSchema, type ExecutorOperation, type InstallSpec } from "../../shared/executor-protocol"

/** What the owner sees in «Что делал ИИ на Mac» (desktop and phone). A
 * separate append-only file, so the signed ledger's strict history format
 * (and any older build reading it) stays untouched. Arguments are reduced to a
 * short summary: typed text and file contents are never stored. */
export const macActivityEntrySchema = z.object({
  id: z.string().min(1).max(64),
  at: z.number().int().nonnegative(),
  kind: z.enum(["command", "access", "stop"]),
  deviceId: z.string().min(1).max(256),
  runId: z.string().max(256).optional(),
  chatId: z.string().max(256).optional(),
  grantId: z.string().max(256).optional(),
  scope: scopeSchema.optional(),
  op: operationSchema.optional(),
  summary: z.string().max(300),
  result: z.enum(["success", "error", "rejected", "unknown", "pending", "approved", "denied", "stopped"]),
  code: z.string().max(128).optional(),
  standing: z.boolean().optional(),
  durationMs: z.number().int().nonnegative().optional(),
}).strict()
export type MacActivityEntry = z.infer<typeof macActivityEntrySchema>

const KEEP = 500
const ROTATE_AT = 2000
const SUMMARY_MAX = 160

const SECRET = /((?:pass(?:word)?|passwd|token|secret|api[-_]?key|auth)[^=\s]*[=:]\s*)(?:(?:bearer|basic|token)\s+)?["']?[^\s"']+/gi
const BEARER = /\b(bearer|basic)\s+[^\s"']+/gi
const CURL_USER = /((?:^|\s)(?:-u|--user|--proxy-user)\s+)[^\s]+/g
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s"']+@/gi
/** Well-known credential shapes: GitHub, OpenAI/Anthropic-style keys, Slack, AWS, Google, GitLab, npm, JWT. */
const TOKEN_SHAPES = /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{12,}|AIza[A-Za-z0-9_-]{20,}|glpat-[A-Za-z0-9_-]{8,}|npm_[A-Za-z0-9]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+)/g
/** Exported for tests. Redacts before clipping, so a cut never exposes half a secret. */
export function redactSecrets(text: string): string {
  return text.replace(URL_USERINFO, "$1***@").replace(BEARER, "$1 ***").replace(SECRET, "$1***").replace(CURL_USER, "$1***").replace(TOKEN_SHAPES, "***")
}
function clip(text: string, max = SUMMARY_MAX): string {
  const flat = redactSecrets(text.replace(/\s+/g, " ").trim())
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
function quote(part: string): string { return /^[\w@%+=:,./-]+$/.test(part) ? part : JSON.stringify(part) }
function webAddress(raw: string): string {
  try { const url = new URL(raw); return `${url.origin}${url.pathname}` } catch { return tm("srvVault.activity.address") }
}
const target = (bundleId?: string) => bundleId ? ` · ${bundleId}` : ""

/** Short, owner-readable argument summary. Never includes typed text or file bytes. */
export function summarizeMacOperation(op: ExecutorOperation, args: unknown, install?: InstallSpec): string {
  const a = (args ?? {}) as Record<string, any>
  switch (op) {
    case "terminal.spawn": {
      const argv = Array.isArray(a.argv) ? a.argv.map(String) : []
      const shell = argv.length === 3 && /(?:^|\/)(?:zsh|bash|sh)$/.test(argv[0]) && /^-l?c$/.test(argv[1])
      return clip(`${shell ? argv[2] : argv.map(quote).join(" ")}${a.cwd ? tm("srvVault.activity.inDir", { cwd: a.cwd }) : ""}`)
    }
    case "terminal.stdin": return tm("srvVault.activity.stdin")
    case "service.start": {
      const argv = Array.isArray(a.argv) ? a.argv.map(String) : []
      const shell = argv.length === 3 && /(?:^|\/)(?:zsh|bash|sh)$/.test(argv[0]) && /^-l?c$/.test(argv[1])
      return clip(tm("srvVault.activity.serviceStart", { name: String(a.name ?? ""), port: a.port ? tm("srvVault.activity.servicePort", { port: String(a.port) }) : "", command: `${shell ? argv[2] : argv.map(quote).join(" ")}${a.cwd ? tm("srvVault.activity.inDir", { cwd: a.cwd }) : ""}` }))
    }
    case "service.list": return tm("srvVault.activity.serviceList")
    case "service.logs": return tm("srvVault.activity.serviceLogs")
    case "service.stop": return tm("srvVault.activity.serviceStop")
    case "files.write": return clip(tm("srvVault.activity.fileWrite", { path: a.path, bytes: String(typeof a.content === "string" ? Buffer.from(a.content, "base64url").length : 0) }))
    case "files.move": return clip(`${a.from} → ${a.to}`)
    case "files.list": case "files.stat": case "files.mkdir": case "files.trash": case "files.read": return clip(String(a.path ?? ""))
    case "ui.click": case "ui.move": return clip(`${Math.round(Number(a.x))}, ${Math.round(Number(a.y))}${target(a.bundleId)}`)
    case "ui.scroll": return clip(tm("srvVault.activity.scroll", { x: String(Math.round(Number(a.x))), y: String(Math.round(Number(a.y))), delta: String(a.deltaY ?? 0), target: target(a.bundleId) }))
    case "ui.type": return clip(tm("srvVault.activity.typeChars", { count: String(typeof a.text === "string" ? [...a.text].length : 0), target: target(a.bundleId) }))
    case "ui.key": return clip(`${[...(Array.isArray(a.modifiers) ? a.modifiers : []), a.key].join("+")}${target(a.bundleId)}`)
    case "ui.inspect": case "ui.screenshot": case "ui.stream.start": case "ui.stream.stop": return a.bundleId ? String(a.bundleId) : tm("srvVault.activity.wholeScreen")
    case "browser.navigate": return clip(webAddress(String(a.url ?? "")))
    case "browser.click": return clip(String(a.selector ?? ""))
    case "browser.type": return clip(tm("srvVault.activity.browserType", { selector: String(a.selector ?? ""), count: String(typeof a.text === "string" ? [...a.text].length : 0) }))
    case "browser.screenshot": return tm("srvVault.activity.browserShot")
    case "preview.exec": return clip(tm("srvVault.activity.previewAction", { action: String(a.action ?? ""), detail: a.action === "open" ? ` ${webAddress(String(a.url ?? ""))}` : "" }))
    case "ios.exec": return clip(tm("srvVault.activity.iosAction", { action: String(a.action ?? ""), detail: a.action === "openUrl" ? ` ${webAddress(String(a.url ?? ""))}` : a.action === "text" ? ` (${typeof a.text === "string" ? [...a.text].length : 0})` : "" }))
    case "install.run": return clip(install ? `${install.displayName} (${install.kind}: ${install.identifier})` : tm("srvVault.activity.install"))
  }
}

export class MacActivityLog {
  readonly #path: string
  readonly #entries: MacActivityEntry[] = []
  readonly #now: () => number
  #lines = 0
  constructor(options: { dataDir: string; now?: () => number }) {
    const directory = join(options.dataDir, "mac-executor")
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    this.#path = join(directory, "activity.jsonl")
    this.#now = options.now ?? Date.now
    let source = ""
    try { source = readFileSync(this.#path, "utf8") } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
    for (const line of source.split("\n")) {
      if (!line) continue
      this.#lines++
      // Display history only: a damaged line is skipped, never trusted.
      try { const parsed = macActivityEntrySchema.safeParse(JSON.parse(line)); if (parsed.success) this.#entries.push(parsed.data) } catch { /* skip */ }
    }
    this.#entries.splice(0, Math.max(0, this.#entries.length - KEEP))
  }

  record(input: Omit<MacActivityEntry, "id" | "at"> & { at?: number }): MacActivityEntry | undefined {
    const parsed = macActivityEntrySchema.safeParse({ ...input, id: `act-${randomBytes(9).toString("base64url")}`, at: input.at ?? this.#now(), summary: clip(input.summary, 300) })
    if (!parsed.success) return undefined
    const entry = parsed.data
    this.#entries.push(entry)
    if (this.#entries.length > KEEP) this.#entries.splice(0, this.#entries.length - KEEP)
    try {
      if (++this.#lines > ROTATE_AT) {
        const temporary = `${this.#path}.tmp`
        writeFileSync(temporary, this.#entries.map(row => JSON.stringify(row)).join("\n") + "\n", { mode: 0o600 })
        renameSync(temporary, this.#path)
        this.#lines = this.#entries.length
      } else appendFileSync(this.#path, `${JSON.stringify(entry)}\n`, { mode: 0o600 })
      chmodSync(this.#path, 0o600)
    } catch { /* Activity is informational; a full disk never blocks a stop or a command. */ }
    return entry
  }

  /** Newest first. */
  list(options: { limit?: number; before?: number; deviceId?: string } = {}): MacActivityEntry[] {
    const limit = Math.max(1, Math.min(200, options.limit ?? 50))
    const rows: MacActivityEntry[] = []
    for (let index = this.#entries.length - 1; index >= 0 && rows.length < limit; index--) {
      const entry = this.#entries[index]!
      if (options.before !== undefined && entry.at >= options.before) continue
      if (options.deviceId && entry.deviceId !== options.deviceId) continue
      rows.push(entry)
    }
    return rows
  }
}
