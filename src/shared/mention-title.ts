/**
 * Composer mention tokens as plain words, for chat titles and previews: a title is read by people, never as
 * `@[sysagent:qa-helper] text`. A system agent becomes its name (the first one, when the text starts with it, with a
 * colon after it), files and folders their last path segment, skills and tools their name; the rest drops out.
 */
const TOKEN_RE = /@\[(file|folder|skill|agent|sysagent|tool|quote|diff|pasted|chatHistory|secret):([^\]]*)\]|\{\{secret:[A-Z][A-Z0-9_]{1,63}\}\}/g

/** "qa-helper" -> "Qa helper": what stands in for an agent whose name is not known here. */
export function slugToWords(slug: string): string {
  const words = slug.replace(/[-_]+/g, " ").trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : ""
}

/** A stored chat name that still carries a mention token (made before titles were cleaned) as words. */
export const readableChatName = (name: string | null | undefined): string => (name && name.includes("@[") ? plainMentionText(name) : name ?? "")

export function plainMentionText(text: string, agentName?: (slug: string) => string | null | undefined): string {
  let leading = true
  const out = text.replace(TOKEN_RE, (all, type: string | undefined, body: string | undefined, offset: number) => {
    if (!type) return ""
    const isStart = leading && text.slice(0, offset).trim() === ""
    leading = false
    let word = ""
    if (type === "sysagent") word = agentName?.(body ?? "") || slugToWords(body ?? "")
    else if (type === "file" || type === "folder") word = (body ?? "").split(":").pop()!.split("/").filter(Boolean).pop() ?? ""
    else if (type === "skill" || type === "agent" || type === "tool") word = body ?? ""
    return word && isStart && type === "sysagent" ? word + ":" : word
  })
  return out.replace(/\s+/g, " ").replace(/:\s*:/g, ":").trim()
}
