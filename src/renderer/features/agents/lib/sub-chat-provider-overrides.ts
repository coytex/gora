import { appStore } from "../../../lib/jotai-store"
import {
  subChatProviderOverridesAtom,
} from "../atoms"
import type { ChatProviderId } from "./chat-provider"

/** Upper bound for the persisted (localStorage) override map. */
const MAX_PROVIDER_OVERRIDES = 500

/**
 * Pin the provider a sub-chat actually sent with. Called on first send from
 * the transports, so empty / never-used sub-chats don't get persisted entries.
 */
export function pinSubChatProvider(
  subChatId: string,
  provider: ChatProviderId,
): void {
  const prev = appStore.get(subChatProviderOverridesAtom)
  if (prev[subChatId]) return
  const entries = Object.entries(prev)
  // Insertion order ≈ age: drop the oldest when over the cap.
  const kept =
    entries.length >= MAX_PROVIDER_OVERRIDES
      ? entries.slice(entries.length - MAX_PROVIDER_OVERRIDES + 1)
      : entries
  appStore.set(subChatProviderOverridesAtom, {
    ...Object.fromEntries(kept),
    [subChatId]: provider,
  })
}

/** Drop overrides for deleted / archived sub-chats. */
export function pruneSubChatProviderOverrides(
  subChatIds: Iterable<string>,
): void {
  const prev = appStore.get(subChatProviderOverridesAtom)
  let next: Record<string, ChatProviderId> | null = null
  for (const id of subChatIds) {
    if (!(id in prev)) continue
    if (!next) next = { ...prev }
    delete next[id]
  }
  if (next) appStore.set(subChatProviderOverridesAtom, next)
}
