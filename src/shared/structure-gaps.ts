/**
 * Scanner gaps: items an AI agent found in a project's code that the static scanner did not.
 * Wire types of the tracker (`structure.scannerGaps*` procedures) and of the anonymous report a
 * customer install sends to the vendor (`POST /v1/scanner-gaps`).
 */
import { z } from "zod"

export interface ScannerGapExample { projectId: string; projectName: string; file: string; line: number | null; snippet: string; key: string; name: string }
export interface ScannerGapView {
  id: string
  kind: "endpoint" | "table" | "service" | "queue" | "link"
  language: string
  stacks: string[]
  signature: string
  count: number
  projects: number
  firstSeen: number
  lastSeen: number
  status: "open" | "fixed" | "ignored"
  examples: ScannerGapExample[]
  sentAt: number | null
  exampleSentAt: number | null
  /** Other installs that reported this pattern (only a vendor server that accepts reports has any). */
  installs?: number
}
export interface ScannerGapsUpstreamView { enabled: boolean; endpoint: string | null; installId: string; lastSentAt: number | null; pending: number; lastError: string | null }

export const SCANNER_GAP_KINDS = ["endpoint", "table", "service", "queue", "link"] as const
export const SCANNER_GAP_STATUSES = ["open", "fixed", "ignored"] as const
export const SCANNER_GAPS_PATH = "/v1/scanner-gaps"
export const SCANNER_GAPS_EXAMPLE_PATH = "/v1/scanner-gaps/example"
/** The receiver refuses bodies above this. */
export const SCANNER_GAPS_MAX_BODY = 64 * 1024
export const SCANNER_GAPS_MAX_PATTERNS = 200

const language = z.string().min(1).max(24).regex(/^[a-z0-9+#._-]+$/)
const stacks = z.array(z.string().min(1).max(40).regex(/^[A-Za-z0-9@/._-]+$/)).max(8)

/** One pattern as it travels: literal-free, no paths, no names. */
export const upstreamPatternSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  kind: z.enum(SCANNER_GAP_KINDS),
  language,
  stacks,
  signature: z.string().max(200),
  count: z.number().int().min(0).max(1_000_000),
  projects: z.number().int().min(0).max(100_000),
}).strict()
export type UpstreamPattern = z.infer<typeof upstreamPatternSchema>

export const upstreamPayloadSchema = z.object({
  installId: z.string().uuid(),
  appVersion: z.string().max(40),
  patterns: z.array(upstreamPatternSchema).min(1).max(SCANNER_GAPS_MAX_PATTERNS),
}).strict()
export type UpstreamPayload = z.infer<typeof upstreamPayloadSchema>

/** One example the owner chose to send: masked snippet, the file's base name, nothing else. */
export const upstreamExamplePayloadSchema = z.object({
  installId: z.string().uuid(),
  appVersion: z.string().max(40),
  id: z.string().regex(/^[0-9a-f]{16}$/),
  kind: z.enum(SCANNER_GAP_KINDS),
  language,
  stacks,
  signature: z.string().max(200),
  example: z.object({ snippet: z.string().max(200), file: z.string().max(120).regex(/^[^/\\]*$/) }).strict(),
}).strict()
export type UpstreamExamplePayload = z.infer<typeof upstreamExamplePayloadSchema>
