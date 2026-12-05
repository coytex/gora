/**
 * What a subagent's Task call returns. The child's whole stream (every text block between its tool calls, its
 * narration) used to be concatenated, so one chatty child could fill the parent's context. Now: its last assistant
 * block (the text after its final tool call; the last non-empty block when it ended on a tool call), bounded, plus a
 * one-line footer saying how much was left out.
 */
export const CHILD_RESULT_LIMIT = 6_000

export class ChildResultCollector {
  private blocks: string[] = []
  private open = false
  private tools = 0

  /** One event of the child's stream: a text delta extends the current block, any tool event closes it. */
  push(event: { type?: string; delta?: string } | null | undefined): void {
    if (!event?.type) return
    if (event.type === "text-delta") {
      if (!this.open) { this.blocks.push(""); this.open = true }
      this.blocks[this.blocks.length - 1] += String(event.delta ?? "")
    } else if (event.type.startsWith("tool-")) {
      if (event.type === "tool-input-start" || event.type === "tool-input-available") this.tools += event.type === "tool-input-available" ? 1 : 0
      this.open = false
    }
  }

  /** The text to return and what was dropped. */
  result(limit = CHILD_RESULT_LIMIT): { text: string; omittedBlocks: number; toolCalls: number; truncated: boolean } {
    const blocks = this.blocks.map((block) => block.trim()).filter(Boolean)
    const last = blocks.at(-1) ?? ""
    const truncated = last.length > limit
    return {
      text: truncated ? `${last.slice(0, limit).trimEnd()}\n[…cut: ${last.length - limit} more characters]` : last,
      omittedBlocks: Math.max(0, blocks.length - 1),
      toolCalls: this.tools,
      truncated,
    }
  }
}

/** The Task result for the parent: the child's final message and, when it did more than say it, a footer. */
export function formatChildResult(collector: ChildResultCollector, runId: string, limit = CHILD_RESULT_LIMIT): string {
  const { text, omittedBlocks, toolCalls, truncated } = collector.result(limit)
  if (!omittedBlocks && !truncated) return text
  // i18n-ignore: text for the parent model
  return `${text}\n\n[Only the subagent's final message is shown (${omittedBlocks} earlier text block(s), ${toolCalls} tool call(s) not included). Details: subagent_status {runId: "${runId}"}.]`
}
