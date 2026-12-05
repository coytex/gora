/** The first sentence of «Зачем нужен»: the same kind of subtitle for a built-in agent and a custom one (never the English tags). */
export function firstSentence(text: string | null | undefined): string {
  const line = (text ?? "").split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? ""
  const match = line.match(/^.*?[.!?…](?=\s|$)/)
  return (match ? match[0] : line).replace(/\.$/, "")
}
