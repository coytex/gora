import { atom } from "jotai"
import { atomFamily } from "jotai/utils"

// ============================================================================
// MESSAGE WINDOWING (progressive rendering for long chats)
// ============================================================================
// Rendering every message group of a long conversation at once is expensive
// (hundreds of mounted components + DOM nodes) and can freeze the renderer.
// Instead we mount only the most-recent N groups and reveal older ones on
// demand ("load earlier" button / scroll-up). The bottom of the chat — where
// streaming happens and where the view is anchored — is always rendered, so
// auto-scroll and live updates are unaffected.

// How many of the most-recent message groups to render initially.
export const INITIAL_VISIBLE_GROUPS = 15

// How many additional older groups to reveal per "load earlier" step.
export const LOAD_MORE_STEP = 15

/**
 * Per-subchat count of the most-recent message groups to keep mounted.
 *
 * Shared between `IsolatedMessagesSection` (which slices the rendered groups)
 * and the chat-search scroll logic (which raises the count when jumping to a
 * match that lives in a currently-windowed-out group). Kept per-subchat so
 * split panes window independently.
 */
export const visibleGroupCountAtomFamily = atomFamily((_subChatId: string) =>
  atom<number>(INITIAL_VISIBLE_GROUPS),
)
