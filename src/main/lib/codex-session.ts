/** Provider-owned IDs only; retain legacy Codex metadata without accepting other engines. */
export function codexSessionId(messages: any[], requested?: string): string | undefined {
  const owned = messages.filter(message => {
    const meta = message?.metadata
    return message?.role === "assistant" && typeof meta?.sessionId === "string" && meta.sessionId.length > 0 &&
      (meta.provider === "codex" || (!meta.provider && typeof meta.model === "string" && /codex|^gpt-/i.test(meta.model)))
  })
  if (requested && owned.some(message => message.metadata.sessionId === requested)) return requested
  return owned.at(-1)?.metadata.sessionId
}
