/** The server's view of the board's activity (`kanban.activity`) merged into what this window knows by itself. */
export interface ServerActivity {
  working: readonly string[]
  needsInput: readonly string[]
}

/** Chats in «В работе»: loading in this window plus the server's working chats. */
export function mergeWorking(local: Iterable<string>, activity: ServerActivity | undefined): Set<string> {
  return new Set([...local, ...(activity?.working ?? [])])
}

/** Chats in «Нужен ответ»: asking in this window plus the server's chats waiting for an answer. */
export function mergeNeedsInput(local: Iterable<string>, activity: ServerActivity | undefined): Set<string> {
  return new Set([...local, ...(activity?.needsInput ?? [])])
}
