/** Shapes the preview host (main) sends to the renderer: plain text records and counters, nothing from the page's DOM. */
export type ConsoleLevel = "log" | "info" | "debug" | "warn" | "error" | "exception"

export interface ConsoleEntry {
  id: number
  ts: number
  level: ConsoleLevel
  text: string
  /** Where it came from, as `url:line` (logical address, redacted). */
  source?: string
}

export interface NetworkEntry {
  id: number
  requestId: string
  ts: number
  method: string
  url: string
  status?: number
  statusText?: string
  /** CDP resource type: Document, Script, XHR, Fetch, Image… */
  type?: string
  durationMs?: number
  size?: number
  /** CDP error text of a request that failed (not one the page cancelled itself). */
  failed?: string
  headers?: Record<string, string>
}

export interface PreviewCounts {
  console: number
  warnings: number
  errors: number
  network: number
  failedRequests: number
  /** What the badge shows: console errors, uncaught exceptions and failed requests. */
  badge: number
}

export type EntryKind = "console" | "network"

/** One session per project: cookies and storage of one project's preview never reach another's. */
export const PREVIEW_PARTITION_PREFIX = "persist:preview:"
const PARTITION_RE = /^persist:preview:[A-Za-z0-9._-]{1,80}$/

export function previewPartition(projectId: string): string {
  const safe = projectId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "default"
  return `${PREVIEW_PARTITION_PREFIX}${safe}`
}

export function isPreviewPartition(value: unknown): value is string {
  return typeof value === "string" && PARTITION_RE.test(value)
}
