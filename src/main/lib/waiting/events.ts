/** «Что ждёт вас» changed: a card was saved or decided, a question was asked, answered or put aside. */
import { EventEmitter } from "node:events"

export const waitingEvents = new EventEmitter()
waitingEvents.setMaxListeners(50)

let pending: ReturnType<typeof setTimeout> | null = null

/** Many changes close together make one event (the subscribers recompute the list once). */
export function notifyWaitingChanged(): void {
  if (pending) return
  pending = setTimeout(() => {
    pending = null
    waitingEvents.emit("changed")
  }, 400)
  pending.unref?.()
}
