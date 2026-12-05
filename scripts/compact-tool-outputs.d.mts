/** Types for the tests that import scripts/compact-tool-outputs.mjs. */
export const TOOL_OUTPUT_CAP_BYTES: number
export const TOOL_OUTPUT_HEAD_BYTES: number
export const TOOL_OUTPUT_TAIL_BYTES: number
export function cutText(text: string, headBytes?: number, tailBytes?: number): string
export function capToolValue(value: unknown, capBytes?: number): { value: unknown; fullBytes: number; fullText: string } | null
export function safeToolFileName(id: string): string
export function capToolPart<T>(part: T, spill: (file: string, text: string) => void): T
export function capToolOutputsInMessages(messages: unknown[], spill: (file: string, text: string) => void): { messages: unknown[]; capped: number }
export interface CompactOptions {
  db: string
  toolOutputDir: string
  minBytes: number
  apply: boolean
  only?: string
}
export interface CompactResult {
  totals: { rows: number; rewritten: number; skippedActive: number; skippedChanged: number; skippedInvalid: number; parts: number; before: number; after: number; spilled: number }
  report: Array<{ id: string; before: number; after: number; parts: number }>
}
export function compact(options: CompactOptions, Database: new (...args: any[]) => any): CompactResult
