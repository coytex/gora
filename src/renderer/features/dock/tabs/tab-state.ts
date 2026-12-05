import { atomWithStorage } from "jotai/utils"
import { useCallback, useRef } from "react"
import type { DockChatContent } from "../dock-model"
import { useDockChatContent } from "../use-dock"

/** Which sections of «Сведения» the owner folded (per window). */
export const overviewCollapsedAtom = atomWithStorage<Record<string, boolean>>(
  "gora:dock:overview-collapsed:v1",
  {},
  undefined,
  { getOnInit: true },
)

/**
 * One chat's content record (`gora:dock:chat:v1`, up to 200 chats, the newest first) and an updater: the dock's
 * `useDockChatContent` that also skips a write which changes nothing, so an effect that repeats itself does not
 * reshuffle the chats or rewrite storage.
 */
export function useChatContent(
  chatId: string,
): [DockChatContent, (update: (prev: DockChatContent) => DockChatContent) => void] {
  const [content, write] = useDockChatContent(chatId)
  const latest = useRef(content)
  latest.current = content
  const update = useCallback(
    (fn: (prev: DockChatContent) => DockChatContent) => {
      if (fn(latest.current) === latest.current) return
      write(fn)
    },
    [write],
  )
  return [content, update]
}
