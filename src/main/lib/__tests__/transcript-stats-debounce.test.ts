/** Derived stats of a streaming sub-chat are recomputed at most every 30 s. SQLite: run under Electron's Node. */
import { describe, expect, it } from "vitest"

describe.skipIf(!process.versions.electron)("transcript cache while streaming", () => {
  it("serves the stale value of a streaming sub-chat for 30 s, then recomputes; a finished stream recomputes at once", async () => {
    const Database = (await import("better-sqlite3")).default
    const { createTranscriptCache, readSubChatHeads } = await import("../sub-chat-transcript-cache")
    const sqlite = new Database(":memory:")
    sqlite.exec("CREATE TABLE sub_chats (id TEXT PRIMARY KEY, chat_id TEXT, mode TEXT, messages TEXT, message_revision INTEGER DEFAULT 0)")
    sqlite.prepare("INSERT INTO sub_chats (id, chat_id, mode, messages) VALUES ('s','c','agent','[]')").run()
    const bump = (n: number) => sqlite.prepare("UPDATE sub_chats SET messages = ?, message_revision = message_revision + 1 WHERE id = 's'").run(JSON.stringify(new Array(n).fill(1)))

    let clock = 1_000
    let streaming = true
    let derives = 0
    const cache = createTranscriptCache<number>({
      derive: (json) => { derives += 1; return (JSON.parse(json) as unknown[]).length },
      isStreaming: () => streaming,
      now: () => clock,
    })
    const value = async () => (await cache.resolve(sqlite, readSubChatHeads(sqlite, ["s"]))).get("s")

    bump(1)
    expect(await value()).toBe(1)
    expect(derives).toBe(1)

    // The stream appends; the stats stay as they were.
    for (let i = 2; i <= 6; i++) { bump(i); clock += 1_000; expect(await value()).toBe(1) }
    expect(derives).toBe(1)
    expect(cache.stats.deferred).toBe(5)

    // 30 s after the last derive: recomputed.
    clock += 30_000
    bump(7)
    expect(await value()).toBe(7)
    expect(derives).toBe(2)

    // The stream ended: the next call is exact, whatever the age.
    streaming = false
    bump(8)
    expect(await value()).toBe(8)
    expect(derives).toBe(3)
  })
})
