/**
 * `waiting.*`: «Что ждёт вас» for the phone (src/main/lib/waiting/). `list` is everything that needs the owner,
 * `onChange` is the live snapshot the phone raises notifications from (first the current one, then one per change),
 * `rework` / `answer` are «Доработать…» and «Ответить» sent to the card's agent from the server. Accept, reject,
 * confirm and stub are the existing `previewVersion.*` and `passport.*` procedures. Same people as the preview.
 */
import { observable } from "@trpc/server/observable"
import { z } from "zod"
import { WAITING_REWORK_MAX, waitingFingerprint, waitingLite, type WaitingItem, type WaitingSnapshot } from "../../../../shared/waiting"
import { markLive } from "../../push"
import { assertDevicePath } from "../../device-file-scope"
import { isPathHiddenFrom, privateProjectIds, viewerOf } from "../../project-visibility"
import { answerFromPhone, hideResultsFromPhone, listWaiting, reworkFromPhone, waitingEvents } from "../../waiting"
import { publicProcedure, router, type Context } from "../index"
import { pushDeviceOf } from "./push"

const POLL_MS = 30_000

/** What a phone raises an OS notification from: a private project's cards keep their id, not their words. */
// i18n-ignore: the label is part of the snapshot contract the phone shows in place of a private project's words
export const PRIVATE_WAITING_LABEL = "Приватный проект"
export function liteForSnapshot(item: WaitingItem, privateIds: ReadonlySet<string>) {
  const lite = waitingLite(item)
  if (!privateIds.has(item.projectId)) return lite
  return { ...lite, projectName: PRIVATE_WAITING_LABEL, title: PRIVATE_WAITING_LABEL, summary: "" }
}

function allowedFor(ctx: Context): (path: string) => boolean {
  const viewer = viewerOf(ctx)
  return (path) => {
    try {
      // A private project's cards are for the owner's devices only.
      if (isPathHiddenFrom(viewer, path)) return false
      assertDevicePath(ctx, path)
      return true
    } catch {
      return false
    }
  }
}

export const waitingRouter = router({
  list: publicProcedure.query(({ ctx }) => listWaiting(allowedFor(ctx))),

  onChange: publicProcedure.subscription(({ ctx }) =>
    observable<WaitingSnapshot>((emit) => {
      const allowed = allowedFor(ctx)
      const deviceId = pushDeviceOf(ctx)
      const unlive = deviceId ? markLive(deviceId) : () => {}
      let seq = 0
      let last = ""
      let busy = false
      let again = false
      let closed = false
      const push = async (): Promise<void> => {
        if (busy) {
          again = true
          return
        }
        busy = true
        try {
          do {
            again = false
            const list = await listWaiting(allowed)
            if (closed) return
            const fingerprint = waitingFingerprint(list)
            if (fingerprint !== last) {
              last = fingerprint
              seq += 1
              const privateIds = privateProjectIds()
              emit.next({ seq, blocked: list.blocked, items: list.items.map((item) => liteForSnapshot(item, privateIds)) })
            }
          } while (again)
        } catch {
          /* the next change or poll tries again */
        } finally {
          busy = false
        }
      }
      const listener = () => void push()
      waitingEvents.on("changed", listener)
      const timer = setInterval(listener, POLL_MS)
      timer.unref?.()
      void push()
      return () => {
        closed = true
        unlive()
        waitingEvents.off("changed", listener)
        clearInterval(timer)
      }
    }),
  ),

  rework: publicProcedure.input(z.object({ cardId: z.string().min(1).max(200), text: z.string().min(1).max(WAITING_REWORK_MAX + 1) }).strict()).mutation(({ input }) => reworkFromPhone(input.cardId, input.text)),

  /** «Скрыть старые»: result cards leave the list without being accepted or rejected. */
  hideResults: publicProcedure.input(z.object({ cardIds: z.array(z.string().min(1).max(200)).min(1).max(200) }).strict()).mutation(({ input }) => hideResultsFromPhone(input.cardIds)),

  answer: publicProcedure.input(z.object({ needId: z.string().min(1).max(200), value: z.string().min(1).max(500) }).strict()).mutation(({ input }) => answerFromPhone(input.needId, input.value)),
})
