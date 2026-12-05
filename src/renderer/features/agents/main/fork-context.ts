import { createContext } from "react"

// Context for the fork callback — kept in its own leaf module so that
// `assistant-message-item.tsx` can consume it without importing
// `isolated-message-group.tsx`. That import used to close a cycle
// (messages-list → assistant-message-item → isolated-message-group → messages-list)
// which, combined with Fast Refresh-incompatible exports, caused an infinite
// HMR invalidation loop in dev (renderer freeze / black screen).
export const ForkContext = createContext<((messageId: string) => void) | null>(
  null,
)
