/**
 * The owner's messages to a busy project main chat. A new message does not
 * cancel the turn in flight (that killed three turns in two minutes, and the
 * work around them): it waits here and starts the next turn when the current
 * one ends. Messages that pile up meanwhile are one turn, in the order sent.
 * «Прервать и отправить сейчас» (`sendNow`) lets the waiting messages start at
 * once; the run registry then replaces the turn the usual way, which leaves
 * the subagents and tasks of the project running.
 */

export interface OwnerQueueBody {
  clientMessageId: string
  input: { subChatId: string; prompt: string; images?: unknown[]; files?: unknown[] }
}

/** What a queued message shows in the composer. */
export interface OwnerQueueEntry {
  id: string
  preview: string
  at: number
}

interface Waiter<B> {
  entry: OwnerQueueEntry
  body: B
  resolve: (result: object) => void
  reject: (error: unknown) => void
}

interface Group<B> {
  waiters: Array<Waiter<B>>
  interrupt: boolean
  wake: (() => void) | null
}

export interface OwnerQueueDeps {
  /** Resolves once the sub-chat has no active run (immediately when it has none). */
  waitIdle: (subChatId: string, wake: Promise<void>) => Promise<void>
  isActive: (subChatId: string) => boolean
  now?: () => number
}

const PREVIEW_CHARS = 140

export function mergeOwnerBodies<B extends OwnerQueueBody>(bodies: readonly B[]): B {
  const [leader] = bodies
  if (bodies.length === 1) return leader
  const images = bodies.flatMap((body) => body.input.images ?? [])
  const files = bodies.flatMap((body) => body.input.files ?? [])
  return {
    ...leader,
    input: {
      ...leader.input,
      prompt: bodies.map((body) => body.input.prompt).filter((text) => text.trim()).join("\n\n"),
      ...(images.length ? { images } : {}),
      ...(files.length ? { files } : {}),
    },
  }
}

export class OwnerMessageQueue<B extends OwnerQueueBody> {
  private readonly groups = new Map<string, Group<B>>()
  private seq = 0

  constructor(private readonly deps: OwnerQueueDeps) {}

  /** A message to this sub-chat has to wait: a turn is in flight, or earlier messages are still waiting. */
  shouldHold(subChatId: string): boolean {
    return this.groups.has(subChatId) || this.deps.isActive(subChatId)
  }

  list(subChatId: string): OwnerQueueEntry[] {
    return (this.groups.get(subChatId)?.waiters ?? []).map((waiter) => waiter.entry)
  }

  /** Let the waiting messages start now, replacing the turn in flight. Returns how many were waiting. */
  sendNow(subChatId: string): number {
    const group = this.groups.get(subChatId)
    if (!group) return 0
    group.interrupt = true
    group.wake?.()
    return group.waiters.length
  }

  /**
   * Queue `body` behind the turn in flight. `start` receives the merged message of everyone who waited and returns
   * the started run; every waiter gets that run (the others as a deduplicated acknowledgement), so their viewers
   * follow the same turn.
   */
  submit<R extends object>(body: B, start: (merged: B) => Promise<R>): Promise<R> {
    const subChatId = body.input.subChatId
    let group = this.groups.get(subChatId)
    const duplicate = group?.waiters.find((waiter) => waiter.body.clientMessageId === body.clientMessageId)
    const result = new Promise<R>((resolve, reject) => {
      if (duplicate) {
        // A retry of a message that is already waiting joins it instead of queueing twice.
        const first = duplicate.resolve
        const firstReject = duplicate.reject
        duplicate.resolve = (value) => { first(value); resolve(value as R) }
        duplicate.reject = (error) => { firstReject(error); reject(error) }
        return
      }
      const now = (this.deps.now ?? Date.now)()
      const waiter: Waiter<B> = {
        entry: { id: `oq-${(this.seq += 1)}`, preview: body.input.prompt.trim().slice(0, PREVIEW_CHARS), at: now },
        body, resolve: resolve as (result: object) => void, reject,
      }
      if (group) group.waiters.push(waiter)
      else {
        group = { waiters: [waiter], interrupt: false, wake: null }
        this.groups.set(subChatId, group)
        void this.drain(subChatId, group, start)
      }
    })
    return result
  }

  private async drain<R extends object>(subChatId: string, group: Group<B>, start: (merged: B) => Promise<R>): Promise<void> {
    try {
      while (group.waiters.length > 0) {
        while (this.deps.isActive(subChatId) && !group.interrupt) {
          const wake = new Promise<void>((resolve) => { group.wake = resolve })
          await this.deps.waitIdle(subChatId, wake)
        }
        group.wake = null
        const batch = group.waiters.splice(0)
        group.interrupt = false
        try {
          const result = await start(mergeOwnerBodies(batch.map((waiter) => waiter.body)))
          batch.forEach((waiter, index) => waiter.resolve(index === 0 ? result : { ...result, deduplicated: true }))
        } catch (error) {
          batch.forEach((waiter) => waiter.reject(error))
        }
      }
    } finally {
      this.groups.delete(subChatId)
    }
  }
}
