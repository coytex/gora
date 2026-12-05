import type { TodoItem } from "./agent-todo-tool"

export interface TodoToolOutput {
  oldTodos?: TodoItem[]
  newTodos?: TodoItem[]
}

/**
 * A todo tool result is an object for Claude, but other agents (Kimi over ACP, Codex) hand back a plain string such
 * as "Todo list updated. Current todo list: ...". Reading `'oldTodos' in output` on a string throws
 * ("Cannot use 'in' operator"), which unmounted the whole app (React error #520) every time such a chat was opened.
 * Only an object carries todo lists; anything else is "no structured output".
 */
export function todoToolOutput(output: unknown): TodoToolOutput | undefined {
  if (!output || typeof output !== "object" || Array.isArray(output)) return undefined
  return output as TodoToolOutput
}

/** True only when the result explicitly says the previous list was empty (a brand new list). */
export function hasEmptyOldTodos(output: unknown): boolean {
  const object = todoToolOutput(output)
  return object !== undefined && "oldTodos" in object && Array.isArray(object.oldTodos) && object.oldTodos.length === 0
}

export function todoList(value: unknown): TodoItem[] {
  return Array.isArray(value) ? (value as TodoItem[]) : []
}
