import { translate } from "../../lib/i18n"

type DocumentToolResult = { error?: string; entryId?: string; revision?: number; proposedMarkdown?: string; [key: string]: unknown }

/** Decode provider errors before using their text; a JSON payload is not a message. */
export function documentToolErrorText(value: unknown, depth = 0): string | null {
  if (depth > 8) return null
  if (typeof value === "string") {
    if (!value.trim()) return null
    try { return documentToolErrorText(JSON.parse(value), depth + 1) }
    catch { return value.trim() }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item?.type === "text") {
        const error = documentToolErrorText(item.text, depth + 1)
        if (error) return error
      }
    }
    return null
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  return documentToolErrorText(record.error, depth + 1)
    ?? documentToolErrorText(record.errorText, depth + 1)
    ?? documentToolErrorText(record.code, depth + 1)
    ?? documentToolErrorText(record.message, depth + 1)
}

/** Preserve structured proposals even when an ACP failure has no output/result. */
export function documentToolResult(output: unknown, depth = 0): DocumentToolResult | null {
  if (depth > 8) return null
  if (typeof output === "string") { try { return documentToolResult(JSON.parse(output), depth + 1) } catch { return null } }
  if (Array.isArray(output)) return documentToolResult({ content: output }, depth + 1)
  if (!output || typeof output !== "object" || Array.isArray(output)) return null
  const record = output as Record<string, unknown>
  const content = Array.isArray(record.content) ? record.content : []
  const text = content.find((item: Record<string, unknown>) => item?.type === "text")?.text
  const nested = documentToolResult(record.result, depth + 1) ?? documentToolResult(text, depth + 1)
  const errorPayload = documentToolResult(record.errorText, depth + 1)
    ?? documentToolResult(record.error, depth + 1)
    ?? documentToolResult(record.message, depth + 1)
  const value = { ...nested, ...errorPayload, ...record }
  const entryId = typeof record.entryId === "string" ? record.entryId
    : typeof record.id === "string" && "revision" in record ? record.id
    : errorPayload?.entryId ?? nested?.entryId
  const error = errorPayload?.error ?? nested?.error
    ?? documentToolErrorText(record.error) ?? documentToolErrorText(record.errorText)
    ?? (record.isError === true ? documentToolErrorText(text) ?? translate("notesEditor.toolResult.failed") : undefined)
  return {
    ...value, entryId,
    revision: typeof record.revision === "number" ? record.revision : errorPayload?.revision ?? nested?.revision,
    error,
    proposedMarkdown: typeof record.proposedMarkdown === "string" ? record.proposedMarkdown : errorPayload?.proposedMarkdown ?? nested?.proposedMarkdown,
  }
}
