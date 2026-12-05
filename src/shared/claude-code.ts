/**
 * «Claude Code на сервере»: the types the server and the settings card share,
 * the version helpers and the wording of a model-list change. No I/O here.
 */

/** A CLI release number: x.y.z, the only shape the release bucket publishes. */
export const CLAUDE_CODE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/

export function isClaudeCodeVersion(value: unknown): value is string {
  return typeof value === "string" && CLAUDE_CODE_VERSION_PATTERN.test(value)
}

/** Negative when a is older than b, 0 when equal, positive when newer. Non-versions sort as oldest. */
export function compareClaudeCodeVersions(a: string, b: string): number {
  const parse = (value: string) => (isClaudeCodeVersion(value) ? value.split(".").map(Number) : null)
  const left = parse(a)
  const right = parse(b)
  if (!left || !right) return left ? 1 : right ? -1 : 0
  for (let index = 0; index < 3; index += 1) {
    const diff = left[index]! - right[index]!
    if (diff !== 0) return diff
  }
  return 0
}

/** One row of the CLI's model list, reduced to what a person reads: its key and «Fable 5.2». */
export interface ClaudeCodeModel {
  value: string
  label: string
}

/**
 * The readable name of a `supportedModels()` row. The CLI puts it first in the
 * description («Fable 5.1 · Most capable …»); the default row says «currently X».
 */
export function claudeModelLabel(row: { value: string; displayName?: string; description?: string }): string {
  const description = row.description?.trim() ?? ""
  const current = /\(currently ([^)]+)\)/.exec(description)
  if (current) return current[1]!.trim()
  const head = description.split(" · ")[0]?.trim()
  return head || row.displayName?.trim() || row.value
}

/** The list rows without the «default» alias, which only repeats another row. */
export function claudeModelList(rows: Array<{ value: string; displayName?: string; description?: string }>): ClaudeCodeModel[] {
  return rows.filter((row) => row.value !== "default").map((row) => ({ value: row.value, label: claudeModelLabel(row) }))
}

export interface ClaudeModelChange {
  /** A model that stays but is named otherwise now: «Fable 5.1 → Fable 5.2». */
  changed: Array<{ from: string; to: string }>
  added: string[]
  removed: string[]
}

/** What an update does to the picker, by comparing the two lists key by key. */
export function describeModelChange(before: ClaudeCodeModel[], after: ClaudeCodeModel[]): ClaudeModelChange {
  const was = new Map(before.map((model) => [model.value, model.label]))
  const now = new Map(after.map((model) => [model.value, model.label]))
  const changed: ClaudeModelChange["changed"] = []
  const added: string[] = []
  const removed: string[] = []
  for (const [value, label] of now) {
    const previous = was.get(value)
    if (previous === undefined) added.push(label)
    else if (previous !== label) changed.push({ from: previous, to: label })
  }
  for (const [value, label] of was) if (!now.has(value)) removed.push(label)
  return { changed, added, removed }
}

export type ClaudeCodeJobPhase = "idle" | "checking" | "downloading" | "verifying" | "activating" | "done" | "failed"

/** Why an update or a rollback stopped; the card words each in the language pack. */
export type ClaudeCodeErrorCode =
  | "lookup-failed"
  | "unsupported-platform"
  | "download-failed"
  | "checksum-mismatch"
  | "probe-failed"
  | "not-installed"
  | "busy"
  | "failed"

export interface ClaudeCodeJob {
  kind: "update" | "rollback" | null
  phase: ClaudeCodeJobPhase
  /** The version being installed or switched to. */
  version: string | null
  /** The new version was already the active one. */
  unchanged: boolean
  error: { code: ClaudeCodeErrorCode; detail: string } | null
  /** Model lists of the old and the new version once both were probed. */
  change: { before: ClaudeCodeModel[] | null; after: ClaudeCodeModel[] } | null
  finishedAt: number | null
}

export interface ClaudeCodeStatus {
  /** The version new sessions run; null when even the image's number is unknown. */
  activeVersion: string | null
  /** Where it came from: the server image, or an update the owner made. */
  source: "image" | "update"
  activatedAt: number | null
  imageVersion: string | null
  latest: { version: string; checkedAt: number } | null
  updateAvailable: boolean
  /** What «Откатить» would switch to; `version` null is the image's own. */
  previous: { version: string | null } | null
  /** Versions downloaded on the server, newest first. */
  downloaded: string[]
  job: ClaudeCodeJob
}
