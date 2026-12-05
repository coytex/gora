/**
 * When an ACP tool call started and ended, for the duration the chat shows on a step. The call's first
 * `tool-input-available` chunk carries `providerMetadata.custom.startedAt`, its result chunk `custom.endedAt`
 * (the AI SDK keeps them on the saved part as `callProviderMetadata` / `resultProviderMetadata`).
 */
export function createToolTiming(now: () => number = Date.now): (chunk: any) => any {
  const startedAt = new Map<string, number>()
  return (chunk) => {
    const id = chunk?.toolCallId
    if (typeof id !== "string") return chunk
    if (chunk.type === "tool-input-available") {
      let at = startedAt.get(id)
      if (at === undefined) {
        at = now()
        startedAt.set(id, at)
      }
      return { ...chunk, providerMetadata: { ...chunk.providerMetadata, custom: { ...chunk.providerMetadata?.custom, startedAt: at } } }
    }
    if (chunk.type === "tool-output-available" || chunk.type === "tool-output-error") {
      return { ...chunk, providerMetadata: { ...chunk.providerMetadata, custom: { ...chunk.providerMetadata?.custom, endedAt: now() } } }
    }
    return chunk
  }
}
