// One-line summary of a command: drop leading `cd <dir> &&` hops and line
// continuations, keep the first real command (the row truncates visually).
export function summarizeCommand(command: string): string {
  if (!command || typeof command !== "string") return ""
  let text = command.replace(/\s*\\\s*\n\s*/g, " ").trim()
  for (;;) {
    const next = text.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, "")
    if (next === text) break
    text = next
  }
  return text.split("\n")[0]?.trim() ?? ""
}
