/**
 * `gora send --wait` on a queued send follows the message by its clientMessageId (runs.queuedStatus), not by guessing
 * which active run is its own.
 */
import { describe, expect, it } from "vitest"
// @ts-expect-error plain ESM module without types
import { waitForQueuedRun } from "../../../../../../packages/gora-cli/src/commands.mjs"

const session = (outcomes: unknown[], seen: unknown[] = []) => {
  let i = 0
  return { client: { query: async (path: string, input: unknown) => { seen.push({ path, input }); return outcomes[Math.min(i++, outcomes.length - 1)] } } }
}
const quick = { pollMs: 0, sleep: async () => {} }

describe("waitForQueuedRun", () => {
  it("returns the run the queued message started, including one that already finished", async () => {
    const seen: unknown[] = []
    const run = await waitForQueuedRun(session([{ state: "waiting" }, { state: "started", runId: "r-fast" }], seen), { subChatId: "sub", clientMessageId: "m1", ...quick })
    expect(run).toBe("r-fast")
    expect(seen[0]).toEqual({ path: "runs.queuedStatus", input: { subChatId: "sub", clientMessageId: "m1" } })
  })

  it("fails with the reason when the queued message could not start", async () => {
    await expect(waitForQueuedRun(session([{ state: "failed", error: "bad provider" }]), { subChatId: "sub", clientMessageId: "m1", ...quick }))
      .rejects.toThrow(/did not start: bad provider/)
  })

  it("fails at once when the server no longer knows the message (restart)", async () => {
    await expect(waitForQueuedRun(session([{ state: "unknown" }]), { subChatId: "sub", clientMessageId: "m1", ...quick }))
      .rejects.toThrow(/no longer has the queued message/)
  })

  it("times out while the message keeps waiting", async () => {
    let t = 0
    await expect(waitForQueuedRun(session([{ state: "waiting" }]), { subChatId: "sub", clientMessageId: "m1", timeoutMs: 3000, now: () => t, sleep: async () => { t += 1000 } }))
      .rejects.toThrow(/did not start within 3s/)
  })
})
