import { useState } from "react"
import type { UIMessage } from "ai"
import { ChevronDown } from "../../icons/gora"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../components/ui/collapsible"
import { AssistantMessageItem } from "../agents/main/assistant-message-item"
import { translate, useT } from "../../lib/i18n"
import { documentToolErrorText, documentToolResult } from "./tool-result"

type Part = Record<string, unknown>
type DocumentToolResult = ReturnType<typeof documentToolResult>

function record(value: unknown): Part | null {
  if (typeof value === "string") {
    try { return record(JSON.parse(value)) } catch { return null }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Part : null
}

function errorMessage(value: unknown): string | null {
  return documentToolErrorText(value)
}

function readableError(result: DocumentToolResult): string {
  const error = result?.error ?? translate("notesEditor.messages.actionFailed")
  if (error === "REVISION_CONFLICT" || error === "CONFLICT") {
    return translate(result?.proposedMarkdown !== undefined ? "notesEditor.messages.conflictProposal" : "notesEditor.messages.conflictReread")
  }
  // Unknown provider errors can also contain large payloads. The complete value
  // remains in the original part's technical details, never in the main feed.
  if (record(error)) return translate("notesEditor.messages.errorDetails")
  return error.length > 300 ? translate("notesEditor.messages.errorTruncated", { text: error.slice(0, 300) }) : error
}

/** Both live SDK parts and persisted ACP parts represent the same document receipt. */
export function resolveDocumentToolPart(part: Part): { result: DocumentToolResult; input: Part; failed: boolean } {
  const rawInput = record(part.input) ?? {}
  const input = record(rawInput.arguments) ?? record(rawInput.args) ?? rawInput
  let output = part.output ?? part.result
  let failure = errorMessage(part.errorText) ?? errorMessage(part.error)
  let explicitlyFailed = part.state === "output-error" || part.state === "error"
  // ACP wraps MCP results in { result, error }; MCP content may contain JSON text.
  for (let depth = 0; depth < 5; depth++) {
    const value = record(output)
    if (!value) break
    failure ??= errorMessage(value.error)
    explicitlyFailed ||= value.isError === true
    if (value.isError === true && Array.isArray(value.content)) {
      const text = value.content.find(item => item?.type === "text")?.text
      if (typeof text === "string") failure ??= errorMessage(record(text)?.error) ?? (!record(text) ? text : null)
    }
    if (!("result" in value) || "content" in value || "entryId" in value || "revision" in value) break
    output = value.result
  }
  const errorResult = part.errorText != null || part.error != null
    ? documentToolResult({ errorText: part.errorText, error: part.error }) : null
  const outputResult = documentToolResult(output)
  let result = outputResult ?? errorResult
  if (outputResult && errorResult) {
    result = { ...errorResult, ...Object.fromEntries(Object.entries(outputResult).filter(([, value]) => value !== undefined)) }
  }
  failure = result?.error ?? failure
  const failed = explicitlyFailed || !!failure
  if (failed) result = { ...result, error: failure ?? translate("notesEditor.messages.actionFailed") }
  return { result, input, failed }
}

export type DocumentReceiptData = {
  key: string
  title: string
  action: "create" | "patch" | "append" | "move"
  result: NonNullable<DocumentToolResult> & { entryId: string }
  failed: boolean
  unknownOutcome?: boolean
}

/** Reads stay in the activity disclosure; only actual edits need a visible receipt. */
export function collectDocumentReceipts(message: UIMessage, options: { allowUnknownOutcome?: boolean } = {}): DocumentReceiptData[] {
  const parts = message.parts.flatMap(original => {
    const part = original as unknown as Part
    const rawInput = record(part.input)
    const name = String(part.toolName ?? rawInput?.toolName ?? rawInput?.tool ?? part.type ?? "")
    if (!/documents|gora.?document/i.test(name)) return []
    return [{ part, ...resolveDocumentToolPart(part) }]
  })
  const titles = new Map<string, string>()
  for (const { result, input, failed } of parts) {
    if (!failed && result?.entryId) {
      const title = typeof result.title === "string" ? result.title : input.title
      if (typeof title === "string") titles.set(result.entryId, title.trim() || translate("notesEditor.shared.untitled"))
    }
  }
  const receipts = new Map<string, DocumentReceiptData>()
  for (const [index, { part, result, input, failed }] of parts.entries()) {
    const action = input.action === "create_subpage" ? "create" : String(input.action)
    // Older transcripts sometimes retained the tool input but lost its outcome.
    // A complete replacement is safe to compare, never to classify or reapply.
    if (options.allowUnknownOutcome && !result && !failed && action === "patch"
      && (part.state === "call" || part.state === "input-available")
      && part.output == null && part.result == null && part.errorText == null && part.error == null
      && typeof input.entryId === "string" && input.entryId.trim()
      && typeof input.contentMarkdown === "string") {
      const key = `unknown:${String(part.toolCallId ?? index)}`
      receipts.set(key, {
        key, title: titles.get(input.entryId) ?? (typeof input.title === "string" ? input.title : translate("notesEditor.shared.untitled")),
        action: "patch", failed: false, unknownOutcome: true,
        result: { entryId: input.entryId, proposedMarkdown: input.contentMarkdown, comparisonOnly: true },
      })
      continue
    }
    if (!result?.entryId || !["create", "patch", "append", "move"].includes(action)) continue
    if (failed && result.proposedMarkdown === undefined) continue
    const key = failed ? `proposal:${String(part.toolCallId ?? index)}` : `entry:${result.entryId}`
    const previous = receipts.get(key)
    // A replayed older result must not offer undo against a stale revision.
    if (!failed && previous && (previous.result.revision ?? -1) > (result.revision ?? -1)) continue
    receipts.set(key, {
      key, title: titles.get(result.entryId) ?? translate("notesEditor.shared.untitled"), action: action as DocumentReceiptData["action"],
      result: { ...result, entryId: result.entryId }, failed,
    })
  }
  return [...receipts.values()]
}

const actionKeys: Record<string, string> = {
  read_context: "readContext",
  read: "read",
  get: "read",
  list: "list",
  search: "search",
  create: "create",
  patch: "patch",
  append: "append",
  move: "move",
  create_space: "createSpace",
  create_folder: "createFolder",
  update_space: "updateSpace",
  update_folder: "updateFolder",
  list_spaces: "listSpaces",
  list_folders: "listFolders",
  list_sources: "listSources",
  read_source: "readSource",
  list_comments: "listComments",
  add_comment: "addComment",
  resolve_comment: "resolveComment",
  create_subpage: "createSubpage",
  set_parent: "setParent",
  list_children: "listChildren",
}

function activityLabel(part: Part, input: Part): string {
  const rawInput = record(part.input)
  const name = String(rawInput?.toolName ?? part.toolName ?? part.type ?? "")
  if (/startup/i.test(name)) return translate("notesEditor.messages.activity.startup")
  if (/guardian.?review/i.test(name)) return translate("notesEditor.messages.activity.guardian")
  if (part.type === "reasoning" || /thought|thinking/i.test(name)) return translate("notesEditor.messages.activity.thinking")
  if (/documents|gora.?document/i.test(name)) return translate(`notesEditor.messages.actions.${actionKeys[String(input.action)] ?? "documents"}`)
  if (/grep|search/i.test(name)) return translate("notesEditor.messages.activity.grep")
  if (/read/i.test(name)) return translate("notesEditor.messages.activity.read")
  if (/task|subagent/i.test(name)) return translate("notesEditor.messages.activity.task")
  if (/bash|run|exec/i.test(name)) return translate("notesEditor.messages.activity.bash")
  if (/write|edit/i.test(name)) return translate("notesEditor.messages.activity.write")
  return translate("notesEditor.messages.activity.default")
}

export type DocumentActivity = {
  part: Part
  label: string
  state: string
  error: string | null
}

/** Presentation only: never rewrite the transcript used by the transport or storage. */
export function prepareDocumentAssistantMessage(message: UIMessage, status: string, isLastMessage: boolean) {
  const busy = isLastMessage && (status === "submitted" || status === "streaming")
  const conversationParts: UIMessage["parts"] = []
  const activities: DocumentActivity[] = []
  for (const original of message.parts) {
    const part = original as unknown as Part
    if (part.type === "text" || part.type === "tool-AskUserQuestion") {
      conversationParts.push(original)
      continue
    }
    if (part.type === "step-start") continue
    const { input, result, failed } = resolveDocumentToolPart(part)
    const hasResult = part.state === "output-available" || part.state === "result"
      || part.state === "done" || part.output != null || part.result != null
    activities.push({
      part,
      label: activityLabel(part, input),
      state: translate(`notesEditor.messages.state.${failed ? "error" : hasResult ? "done" : busy ? "inProgress" : "noResult"}`),
      error: failed ? readableError(result) : null,
    })
  }
  return { message: { ...message, parts: conversationParts }, activities, busy }
}

function detailText(part: Part) {
  try { return JSON.stringify(part, null, 2) } catch { return translate("notesEditor.messages.detailsUnavailable") }
}

type Props = {
  message: UIMessage
  status: string
  isLastMessage: boolean
  subChatId: string
  chatId: string
}

export function DocumentAssistantMessage({ message, status, isLastMessage, subChatId, chatId }: Props) {
  const t = useT()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const presentation = prepareDocumentAssistantMessage(message, status, isLastMessage)
  const failures = presentation.activities.filter(activity => activity.error)
  const hasText = presentation.message.parts.some(part => part.type === "text" && part.text.trim())
  return <div className="min-w-0 space-y-2">
    {presentation.activities.length > 0 && <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen}>
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-meta text-muted-foreground hover:bg-muted/50">
        <ChevronDown className={`size-3 shrink-0 transition-transform ${detailsOpen ? "" : "-rotate-90"}`} />
        <span>{t("notesEditor.messages.agentActions")}</span>
        <span className="tabular-nums text-muted-foreground">{presentation.activities.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 max-h-64 space-y-1 overflow-y-auto border-l border-border pl-3">
        {presentation.activities.map((activity, index) => <details key={String(activity.part.toolCallId ?? index)} className="rounded-sm px-2 py-1 text-meta">
          <summary className="cursor-pointer text-muted-foreground"><span>{activity.label}</span><span className={`ml-2 ${activity.error ? "text-negative" : ""}`}>{activity.state}</span></summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-muted/40 p-2 text-meta">{detailText(activity.part)}</pre>
        </details>)}
      </CollapsibleContent>
    </Collapsible>}
    {presentation.message.parts.length > 0 && <AssistantMessageItem message={presentation.message} isLastMessage={isLastMessage} isStreaming={presentation.busy && status === "streaming"} status={isLastMessage ? status : "ready"} subChatId={subChatId} chatId={chatId} />}
    {/* A failed step is recoverable: one red dot marks it, the text stays in the secondary colour */}
    {failures.length > 0 && <div role="alert" className="space-y-1 px-2 text-meta leading-5 text-ink-secondary">{[...new Set(failures.map(activity => `${activity.label}: ${activity.error}`))].map(failure => <p key={failure} className="flex gap-2 whitespace-pre-wrap break-words"><span aria-hidden="true" className="mt-2 size-2 shrink-0 rounded-full bg-negative" /><span className="min-w-0">{failure}</span></p>)}</div>}
    {presentation.busy && <p role="status" className="px-2 text-meta text-muted-foreground">{hasText ? t("notesEditor.messages.composing") : t("notesEditor.messages.working")}</p>}
    {!presentation.busy && !hasText && !failures.length && <p className="px-2 text-meta text-muted-foreground">{presentation.activities.length ? t("notesEditor.messages.doneNoText") : t("notesEditor.messages.noText")}</p>}
  </div>
}
