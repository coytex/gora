import type { DockChatContent } from "../dock-model"

/**
 * What the tabs write into the per-chat content record (`gora:dock:chat:v1`, owned by dock-atoms): small pure
 * patches of `DockChatContent` that return the same object when nothing changes, so a repeated write costs nothing.
 * Reveals (`applyReveal`) and the ‹ › history (`stepFilesHistory`) come from dock-model.
 */

export type ChangesSegment = "changes" | "history"
export type ChangesContent = NonNullable<DockChatContent["changes"]>

export function patchChanges(prev: DockChatContent, patch: Partial<ChangesContent>): DockChatContent {
  const current = prev.changes ?? {}
  const changed = (Object.keys(patch) as Array<keyof ChangesContent>).some((key) => patch[key] !== current[key])
  return changed ? { ...prev, changes: { ...current, ...patch } } : prev
}

/** The preview address of the chat. */
export function patchPreviewUrl(prev: DockChatContent, url: string | null): DockChatContent {
  if ((prev.preview?.url ?? null) === url) return prev
  return { ...prev, preview: { ...prev.preview, url } }
}

/** The position in the file history (`historyIndex` is absent until the owner steps, then it is the last item). */
export function filesCursor(content: DockChatContent): { index: number; count: number } {
  const history = content.files?.history ?? []
  return { index: content.files?.historyIndex ?? history.length - 1, count: history.length }
}

export function canStepBack(content: DockChatContent): boolean {
  const { index, count } = filesCursor(content)
  return count > 0 && index > 0
}

export function canStepForward(content: DockChatContent): boolean {
  const { index, count } = filesCursor(content)
  return count > 0 && index >= 0 && index < count - 1
}

/** The file ‹ or › would open, or null. */
export function stepTarget(content: DockChatContent, delta: -1 | 1): string | null {
  const history = content.files?.history ?? []
  const { index } = filesCursor(content)
  return history[index + delta] ?? null
}
