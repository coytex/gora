import { getRunRegistry } from "./runs/registry"

/** Whether a run is active on the sub-chat right now (never throws: a missing registry means not streaming). */
export function isSubChatStreaming(subChatId: string): boolean {
  try {
    return getRunRegistry().isActive(subChatId)
  } catch {
    return false
  }
}
