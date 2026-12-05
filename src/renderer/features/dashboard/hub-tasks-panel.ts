/** How long the Hub's task list must stay empty before its panel is folded (the list loads a moment after opening). */
export const HUB_TASKS_EMPTY_GRACE_MS = 2000

/**
 * The Hub's «Фоновые задачи» panel takes a third of the window, so it is folded once when it is open and there are
 * no tasks at all. It stays reachable (the icon appears with the first task, ⌘⌥4 opens it by hand). Pure.
 */
export function shouldFoldEmptyHubTasks(input: { open: boolean; running: number; finished: number; alreadyFolded: boolean }): boolean {
  return input.open && input.running === 0 && input.finished === 0 && !input.alreadyFolded
}
