/**
 * Messages the main agent sends to a running subagent (`subagent_send`). A child has no input channel while it runs, so
 * a message waits here and the child reads it at its next step: a Claude child at its next tool call (the call is
 * refused once with the message), an API-agent child in the result of its next tool call.
 */
const boxes = new Map<string, string[]>()
const MAX_BOXES = 200

export function postToChild(runId: string, text: string): number {
  if (!boxes.has(runId) && boxes.size >= MAX_BOXES) boxes.delete(boxes.keys().next().value as string)
  const list = boxes.get(runId) ?? []
  list.push(text)
  boxes.set(runId, list)
  return list.length
}

/** The messages waiting for a child, removed from the box. */
export function takeChildMessages(runId: string): string[] {
  const list = boxes.get(runId)
  if (!list?.length) return []
  boxes.delete(runId)
  return list
}

export function hasChildMessages(runId: string): boolean {
  return (boxes.get(runId)?.length ?? 0) > 0
}

export function dropChildMailbox(runId: string): void {
  boxes.delete(runId)
}

/** How the child reads them. */
// i18n-ignore: text for the model
export function describeChildMessages(messages: readonly string[]): string {
  return `[Message from the project's main agent, who started you]\n${messages.join("\n---\n")}`
}
