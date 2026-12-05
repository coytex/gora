/**
 * Tool names the engines other than Claude Code report, mapped to the canonical tool types the chat knows
 * ("tool-Read", "tool-Bash", ...). Kimi and Codex name the same actions in their own words: «FetchURL»,
 * «ReadMediaFile», «TodoList», «Web search», «View Image /path», «Find», a lower-case «grep».
 *
 * Pure: no React, no i18n. The renderer applies it to every tool part (`aliasToolPart`), main and mobile may share it.
 */

type AnyRecord = Record<string, any>

/** The part type without its `tool-` prefix, or null when it is no tool part. */
function toolNameOf(part: AnyRecord): string | null {
  return typeof part?.type === "string" && part.type.startsWith("tool-") ? part.type.slice("tool-".length) : null
}

const ALIASES: Record<string, string> = {
  readmediafile: "Read",
  "read file": "Read",
  reading: "Read",
  "view image": "Read",
  running: "Bash",
  bash: "Bash",
  editing: "Edit",
  writing: "Write",
  fetchurl: "WebFetch",
  fetching: "WebFetch",
  todolist: "TodoWrite",
  find: "Glob",
  grep: "Grep",
  glob: "Glob",
  "web search": "WebSearch",
  websearch: "WebSearch",
  "compact conversation": "Compact",
  agent: "Task",
}

/** The canonical tool name for an engine-specific one («Web search» → "WebSearch"), or null when it needs none. */
export function canonicalToolAlias(name: string): string | null {
  const lower = name.trim().toLowerCase()
  if (!lower) return null
  if (ALIASES[lower]) return ALIASES[lower]
  // «View Image /abs/path»: the first words name the tool, the rest is its target.
  for (const key of ["view image"]) {
    if (lower.startsWith(`${key} `)) return ALIASES[key]!
  }
  return null
}

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"])

/** Kimi and Codex name the file `path`; the chat reads `file_path`. */
export function withFilePath(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input
  const record = input as AnyRecord
  if (typeof record.file_path === "string" && record.file_path) return input
  const path = typeof record.path === "string" && record.path ? record.path : typeof record.filePath === "string" ? record.filePath : ""
  return path ? { ...record, file_path: path } : input
}

function todoStatus(status: unknown): "pending" | "in_progress" | "completed" {
  const value = String(status ?? "").toLowerCase()
  if (value === "done" || value === "completed" || value === "complete") return "completed"
  if (value === "in_progress" || value === "in progress" || value === "running" || value === "active") return "in_progress"
  return "pending"
}

/** Kimi's `{ title, status: "done" }` entries as the todo card's `{ content, status: "completed" }`. */
export function todosFromAcp(todos: unknown): Array<{ content: string; status: "pending" | "in_progress" | "completed"; activeForm?: string }> {
  if (!Array.isArray(todos)) return []
  return todos.flatMap((todo) => {
    if (!todo || typeof todo !== "object") return []
    const entry = todo as AnyRecord
    const content = String(entry.content ?? entry.title ?? entry.text ?? "").trim()
    if (!content) return []
    return [{ content, status: todoStatus(entry.status), ...(typeof entry.activeForm === "string" ? { activeForm: entry.activeForm } : {}) }]
  })
}

/** The path a «View Image /path» title names. */
function pathFromTitle(name: string): string {
  const match = name.match(/^view image\s+(.+)$/i)
  return match?.[1]?.trim() ?? ""
}

/**
 * Give a tool part of another engine the canonical type and input the chat renders. A part that needs nothing is
 * returned as it came (same object), so memoised callers keep their cache.
 */
export function aliasToolPart<T>(part: T): T {
  const record = part as AnyRecord
  const name = toolNameOf(record)
  if (name === null) return part
  const baseInput: AnyRecord = record.input && typeof record.input === "object" && !Array.isArray(record.input) ? record.input : {}

  const canonical = canonicalToolAlias(name)
  // Edit / Write / MultiEdit already have their name; only the file key differs.
  if (!canonical) {
    if (FILE_TOOLS.has(name)) {
      const next = withFilePath(record.input)
      return next === record.input ? part : ({ ...record, input: next } as T)
    }
    return part
  }

  // Already the canonical name: only a web search may still need its query lifted out of the action.
  if (canonical === name && canonical !== "WebSearch") return part

  let input: AnyRecord = baseInput
  switch (canonical) {
    case "Read": {
      const filePath = (withFilePath(input) as AnyRecord).file_path || pathFromTitle(name)
      const media = /^(readmediafile|view image)/i.test(name)
      input = { ...input, ...(filePath ? { file_path: filePath } : {}), ...(media ? { _media: true } : {}) }
      break
    }
    case "TodoWrite":
      input = { ...input, todos: todosFromAcp(input.todos) }
      break
    case "Task":
      input = {
        ...input,
        subagent_type: input.subagent_type || input.subagentType || "agent",
        description: input.description || (typeof input.prompt === "string" ? input.prompt.split("\n")[0]!.slice(0, 80) : ""),
      }
      break
    case "WebSearch": {
      // Codex reports an opened page as a «Web search» item with action.type "openPage".
      const action = input.action && typeof input.action === "object" ? (input.action as AnyRecord) : undefined
      if (action?.type === "openPage" && typeof action.url === "string") {
        return { ...record, type: "tool-WebFetch", input: { ...input, url: action.url } } as T
      }
      const query = input.query || action?.query || (Array.isArray(action?.queries) ? action.queries[0] : "")
      input = { ...input, ...(query ? { query } : {}) }
      break
    }
    case "WebFetch": {
      const url = input.url || (typeof input.action?.url === "string" ? input.action.url : "")
      input = url ? { ...input, url } : input
      break
    }
    default:
      break
  }
  return { ...record, type: `tool-${canonical}`, input } as T
}
