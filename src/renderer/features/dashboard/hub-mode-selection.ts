/**
 * Which personality the Hub header shows. The server's active mode
 * (`chatModes.getActive`, the one the next turn uses) is the truth; the
 * renderer's remembered id only fills the gap until the server answers, and a
 * choice still being saved wins over both so the header does not flick back.
 */
export function resolveHubModeSelection(input: {
  modeIds: readonly string[]
  /** `chatModes.getActive().id`; undefined until the query answered. */
  serverActiveId: string | null | undefined
  /** A choice sent to the server and not confirmed yet. */
  pendingId?: string | null
  /** The id this renderer remembers (localStorage). */
  localId?: string | null
}): string | null {
  if (input.pendingId) return input.pendingId
  if (input.serverActiveId !== undefined) return input.serverActiveId ?? input.modeIds[0] ?? null
  return input.localId && input.modeIds.includes(input.localId) ? input.localId : null
}

type ModeRow = { id: string; name: string; systemPrompt?: string | null }

/**
 * The switcher's list: `chatModes.list` (cached up to 30 s) plus the server's
 * active mode when the list does not have it yet (created on the phone or in
 * another window), so the header never shows «Основной» for it.
 */
export function hubModeItems(list: readonly ModeRow[] | undefined, active: ModeRow | null | undefined): Array<{ id: string; name: string; systemPrompt: string }> {
  const items = (list ?? []).map((m) => ({ id: m.id, name: m.name, systemPrompt: m.systemPrompt ?? "" }))
  if (active?.id && !items.some((m) => m.id === active.id)) items.push({ id: active.id, name: active.name, systemPrompt: active.systemPrompt ?? "" })
  return items
}
