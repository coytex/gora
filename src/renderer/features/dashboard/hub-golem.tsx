"use client"

import { useMemo } from "react"
import { atom, useAtomValue } from "jotai"
import { GolemAnim } from "../../components/ui/golem"
import { loadingSubChatsAtom } from "../agents/stores/sub-chat-status"

/**
 * The golem in the Hub header: no background, the blink loop while the chat waits and the working loop (forehead stripes lighting
 * up) while an answer is generated. It subscribes to one boolean (is any sub-chat of this chat streaming), so the message
 * list is not involved and nothing re-renders on a token; the animation itself is CSS.
 */
export function HubGolem({ chatId }: { chatId: string }) {
  const busyAtom = useMemo(() => atom((get) => [...get(loadingSubChatsAtom).values()].includes(chatId)), [chatId])
  const busy = useAtomValue(busyAtom)
  return <GolemAnim kind={busy ? "head-working" : "head"} scale={2} className="mr-1" />
}
