/** One icon and a short human label per tool step, in the bot's language (Gora's UI language). */
import type { StepLabel } from "./stream"
import type { BotText } from "./texts"

const TOOL_ICON = "🛠️"

const KINDS: Array<{ test: RegExp; icon: string; key: string }> = [
  { test: /^(bash|shell|exec|run_command|terminal|command|powershell|sh)$/i, icon: "⚙️", key: "command" },
  { test: /^(edit|write|multiedit|notebookedit|apply_patch|str_replace\w*|create_file|file_edit|file_write)$/i, icon: "✏️", key: "edit" },
  { test: /^(read|view|cat|open_file|file_read|notebookread)$/i, icon: "📖", key: "read" },
  { test: /^(grep|glob|ls|find|search|rg|list_files|file_search|codebase_search)$/i, icon: "🔎", key: "search" },
  { test: /^(websearch|webfetch|web_search|web_fetch|browser\w*|fetch)$/i, icon: "🌐", key: "web" },
  { test: /^(task|agent|subagent|spawn_agent|delegate\w*)$/i, icon: "🤖", key: "agent" },
  { test: /^(todowrite|todo_write|update_plan|plan)$/i, icon: "📝", key: "plan" },
  { test: /^(project_manager|task_\w+)$/i, icon: "🗂", key: "projects" },
  { test: /^telegram(_history)?$/i, icon: "💬", key: "chat" },
  { test: /^(documents?|memory\w*)$/i, icon: "📄", key: "docs" },
]

/** Tools that only look other tools up: not a step the person needs to see. */
const META = /^(toolsearch|tool_search)$/i

/**
 * Never a raw identifier: `mcp__server__tool` is matched by its tool part like a built-in one, anything unknown is one
 * generic label (so repeats fold into «×N»). Meta tools (tool search) return null: no step is shown.
 */
export function describeStep(t: BotText, toolName: string): StepLabel | null {
  const mcp = toolName.trim().match(/^mcp__.+?__(.+)$/)
  const name = (mcp ? mcp[1]! : toolName).trim()
  if (META.test(name)) return null
  const kind = KINDS.find((entry) => entry.test.test(name))
  if (kind) return { icon: kind.icon, label: t(`step.${kind.key}`) }
  return { icon: TOOL_ICON, label: t("step.tool") }
}
