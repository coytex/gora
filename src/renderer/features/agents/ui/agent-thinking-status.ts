/**
 * The raw reasoning of a model is a long stream of English fragments. While it streams, the chat shows one short line
 * in the interface language about what the model seems to be doing, taken from the tail of the stream; the stream
 * itself stays folded until the person opens it.
 */
export type ThinkingStatus = "reading" | "styling" | "editing" | "checking"

const TAIL = 400

// Checked in this order: the later phases of a job win over «let me read», which opens most thoughts
const RULES: ReadonlyArray<readonly [ThinkingStatus, RegExp]> = [
  ["checking", /\b(verify|verif\w*|test(s|ing)?|run(ning)?|check(ing)?|confirm|lint|build|port)\b/i],
  ["styling", /\b(style|styles|styling|css|colou?rs?|palette|font|layout|spacing|warm(er)?|theme|responsive)\b/i],
  ["editing", /\b(edit|write|add(ing)?|insert|replace|change|update|modify|implement|restructure|rewrite|create|section|heading)\b/i],
  ["reading", /\b(read(ing)?|look(ing)?|inspect|open(ing)?|explore|list|find|see|view|file|files|current)\b/i],
]

export function thinkingStatus(text: string): ThinkingStatus | null {
  const tail = text.slice(-TAIL)
  if (!tail.trim()) return null
  for (const [status, pattern] of RULES) if (pattern.test(tail)) return status
  return null
}
