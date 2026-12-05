/**
 * The headless-run mirror (perf plan #10). It used to download the whole sub-chat every 1.5 s with no
 * guard: over a 0.4 MB/s tunnel a 5 MB transcript takes ~12 s, so about eight downloads were in flight
 * at any time for the whole run, while the transcript itself is written twice per turn.
 */
import { describe, expect, it, vi } from "vitest"
import { createTranscriptMirror, type MirroredSubChat } from "../headless-mirror"

type Call = { includeMessages?: boolean; resolve: (value: MirroredSubChat | null) => void; reject: (error: Error) => void }

/** A `chats.getSubChat` whose answers the test hands out one by one. */
function server() {
  const calls: Call[] = []
  const getSubChat = vi.fn((input: { id: string; includeMessages?: boolean }) =>
    new Promise<MirroredSubChat | null>((resolve, reject) => {
      calls.push({ includeMessages: input.includeMessages, resolve, reject })
    }),
  )
  const head = (revision: number): MirroredSubChat => ({ messages: "[]", messageRevision: revision })
  const full = (revision: number, messages: unknown[]): MirroredSubChat => ({ messages: JSON.stringify(messages), messageRevision: revision })
  return { calls, getSubChat, head, full }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const live = () => true
const transcripts = (calls: Call[]) => calls.filter((call) => call.includeMessages !== false).length

describe("createTranscriptMirror", () => {
  it("asks for the row without its transcript first, and for the transcript only when the revision moved", async () => {
    const { calls, getSubChat, head, full } = server()
    const applied: any[][] = []
    const mirror = createTranscriptMirror({ subChatId: "s1", getSubChat, apply: (messages) => applied.push(messages) })

    void mirror.pull(live)
    expect(getSubChat).toHaveBeenLastCalledWith({ id: "s1", includeMessages: false })
    calls[0]!.resolve(head(4))
    await settle()
    expect(getSubChat).toHaveBeenLastCalledWith({ id: "s1" })
    calls[1]!.resolve(full(4, [{ id: "u1" }]))
    await settle()
    expect(applied).toEqual([[{ id: "u1" }]])

    // 20 ticks of a running turn: the revision does not move, nothing is downloaded or applied.
    for (let i = 0; i < 20; i++) {
      void mirror.pull(live)
      calls[calls.length - 1]!.resolve(head(4))
      await settle()
    }
    expect(transcripts(calls)).toBe(1)
    expect(applied).toHaveLength(1)

    // The turn ended and wrote its answer.
    void mirror.pull(live)
    calls[calls.length - 1]!.resolve(head(5))
    await settle()
    calls[calls.length - 1]!.resolve(full(5, [{ id: "u1" }, { id: "a1" }]))
    await settle()
    expect(transcripts(calls)).toBe(2)
    expect(applied[1]).toEqual([{ id: "u1" }, { id: "a1" }])
  })

  it("never has two pulls in flight: ticks during a slow download wait, then one runs", async () => {
    const { calls, getSubChat, head, full } = server()
    const applied: any[][] = []
    const mirror = createTranscriptMirror({ subChatId: "s1", getSubChat, apply: (messages) => applied.push(messages) })

    void mirror.pull(live)
    calls[0]!.resolve(head(1))
    await settle()
    // The transcript download is slow: eight interval ticks pass.
    for (let i = 0; i < 8; i++) void mirror.pull(live)
    await settle()
    expect(calls).toHaveLength(2)

    calls[1]!.resolve(full(1, [{ id: "u1" }]))
    await settle()
    // One pull for all the ticks that waited: a revision check, and no second download.
    expect(calls).toHaveLength(3)
    expect(calls[2]!.includeMessages).toBe(false)
    calls[2]!.resolve(head(1))
    await settle()
    expect(calls).toHaveLength(3)
    expect(applied).toHaveLength(1)
  })

  it("a pull whose caller is gone writes nothing, and the pull that waited behind it still runs", async () => {
    const { calls, getSubChat, head, full } = server()
    const applied: any[][] = []
    const mirror = createTranscriptMirror({ subChatId: "s1", getSubChat, apply: (messages) => applied.push(messages) })

    let cancelled = false
    void mirror.pull(() => !cancelled)
    calls[0]!.resolve(head(2))
    await settle()
    cancelled = true // the user started a turn in this window: the effect was cleaned up
    void mirror.pull(live) // the next effect's pull (e.g. the last one after the run ended)
    calls[1]!.resolve(full(2, [{ id: "stale" }]))
    await settle()
    expect(applied).toEqual([])

    calls[2]!.resolve(head(3))
    await settle()
    calls[3]!.resolve(full(3, [{ id: "u1" }, { id: "a1" }]))
    await settle()
    expect(applied).toEqual([[{ id: "u1" }, { id: "a1" }]])
  })

  it("retries after a failure, and downloads every time when the server reports no revision", async () => {
    const { calls, getSubChat } = server()
    const applied: any[][] = []
    const mirror = createTranscriptMirror({ subChatId: "s1", getSubChat, apply: (messages) => applied.push(messages) })

    void mirror.pull(live)
    calls[0]!.reject(new Error("The Gora server is unreachable"))
    await settle()
    expect(applied).toEqual([])

    for (let i = 0; i < 2; i++) {
      void mirror.pull(live)
      calls[calls.length - 1]!.resolve({ messages: "[]" })
      await settle()
      calls[calls.length - 1]!.resolve({ messages: [{ id: `m${i}` }] })
      await settle()
    }
    expect(applied).toEqual([[{ id: "m0" }], [{ id: "m1" }]])
  })
})
