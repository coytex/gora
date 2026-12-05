import { describe, expect, it } from "vitest"
import {
  capTranscriptText,
  createMemoryBackend,
  PersistentTranscriptCache,
  recordKey,
  type CacheBackend,
} from "../transcript-cache"

const msgs = (n: number, size = 10) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `m${i}`, parts: [{ type: "text", text: "x".repeat(size) }] })))

describe("per-entry cap", () => {
  it("keeps a small transcript whole", () => {
    const text = msgs(5)
    expect(capTranscriptText(text, { maxBytes: 10_000 })).toEqual({ text, start: 0, total: 5, capped: false })
  })

  it("keeps only the last messages of a large one and says where they start", () => {
    const text = msgs(200, 1000) // ~230 KB
    const capped = capTranscriptText(text, { maxBytes: 100_000, tail: 40 })!
    expect(capped.capped).toBe(true)
    expect(capped.total).toBe(200)
    const kept = JSON.parse(capped.text)
    expect(kept.length).toBeLessThan(200)
    expect(kept[kept.length - 1].id).toBe("m199")
    expect(capped.start).toBe(200 - kept.length)
    expect(capped.text.length).toBeLessThanOrEqual(100_000)
  })

  it("shrinks the tail until it fits, down to one message", () => {
    const text = msgs(10, 50_000)
    const capped = capTranscriptText(text, { maxBytes: 120_000, tail: 40 })!
    expect(JSON.parse(capped.text).length).toBeLessThanOrEqual(2)
    expect(capped.start).toBeGreaterThanOrEqual(8)
  })

  it("drops what is not a transcript", () => {
    expect(capTranscriptText("{not json" + "x".repeat(200), { maxBytes: 100 })).toBeNull()
    expect(capTranscriptText('{"a":1}', { maxBytes: 100_000 })).toBeNull()
  })
})

describe("shared database and quota", () => {
  const stored = (id: string, size: number) => ({ subChatId: id, chatId: "c1", revision: 1, text: msgs(1, size) })

  it("a window sees another window's writes when it judges the size cap", async () => {
    const backend = createMemoryBackend()
    let clock = 0
    const a = new PersistentTranscriptCache(backend, { maxBytes: 5_000, now: () => (clock += 100_000) })
    const b = new PersistentTranscriptCache(backend, { maxBytes: 5_000, now: () => (clock += 100_000) })
    await a.putTranscript(stored("s1", 1500))
    await b.putTranscript(stored("s2", 1500))
    await a.putTranscript(stored("s3", 1500))
    await b.putTranscript(stored("s4", 1500))
    const total = [...backend.records.values()].reduce((sum, r) => sum + r.bytes, 0)
    expect(total).toBeLessThanOrEqual(5_000)
  })

  it("a write refused for quota drops the oldest records and is retried once", async () => {
    const inner = createMemoryBackend()
    let failNext = false
    const backend: CacheBackend = {
      ...inner,
      write: async (key, record, row) => {
        if (failNext && key === recordKey("transcript", "big")) {
          failNext = false
          throw Object.assign(new Error("quota"), { name: "QuotaExceededError" })
        }
        return inner.write(key, record, row)
      },
    }
    const cache = new PersistentTranscriptCache(backend, { maxBytes: 100_000 })
    await cache.putTranscript(stored("old", 500))
    failNext = true
    const record = await cache.putTranscript(stored("big", 500))
    expect(record).not.toBeNull()
    expect(inner.records.has(recordKey("transcript", "big"))).toBe(true)
    expect(inner.records.has(recordKey("transcript", "old"))).toBe(false)
  })

  it("an index read that failed is retried on the next call, and close() releases the backend", async () => {
    const inner = createMemoryBackend()
    let reads = 0
    let closed = 0
    const backend: CacheBackend = {
      ...inner,
      readIndex: async () => {
        reads += 1
        if (reads === 1) throw new Error("open failed")
        return inner.readIndex()
      },
      close: () => { closed += 1 },
    }
    const cache = new PersistentTranscriptCache(backend)
    await cache.keys()
    await cache.keys()
    expect(reads).toBe(2)
    cache.close()
    expect(closed).toBe(1)
  })
})

describe("persistent cache", () => {
  const rec = (id: string, bytes: number, revision = 1) => ({ subChatId: id, chatId: "c1", revision, text: JSON.stringify([{ id: "m", pad: "x".repeat(bytes) }]) })

  it("returns what was stored, with its revision", async () => {
    const cache = new PersistentTranscriptCache(createMemoryBackend())
    await cache.putTranscript({ subChatId: "s1", chatId: "c1", revision: 7, text: msgs(3) })
    const got = await cache.getTranscript("s1")
    expect(got?.revision).toBe(7)
    expect(got?.start).toBe(0)
    expect(got?.total).toBe(3)
    expect(await cache.getTranscript("nope")).toBeNull()
  })

  it("evicts the least recently used records past the total cap", async () => {
    let clock = 1
    const cache = new PersistentTranscriptCache(createMemoryBackend(), { maxBytes: 3_000, now: () => clock++ })
    await cache.putTranscript(rec("a", 900))
    await cache.putTranscript(rec("b", 900))
    await cache.putTranscript(rec("c", 900))
    await cache.getTranscript("a") // a is now newer than b
    await cache.putTranscript(rec("d", 900))
    expect(await cache.getTranscript("b")).toBeNull()
    expect(await cache.getTranscript("a")).not.toBeNull()
    expect(await cache.getTranscript("d")).not.toBeNull()
    expect(await cache.size()).toBeLessThanOrEqual(3_000)
  })

  it("never evicts the record it just stored, and refuses one bigger than the whole cache", async () => {
    const cache = new PersistentTranscriptCache(createMemoryBackend(), { maxBytes: 2_000, entryMaxBytes: 5_000 })
    expect(await cache.putTranscript(rec("big", 3_000))).toBeNull()
    expect(await cache.putTranscript(rec("fits", 1_200))).not.toBeNull()
    expect(await cache.getTranscript("fits")).not.toBeNull()
  })

  it("caps one entry to its last messages while the others stay whole", async () => {
    const cache = new PersistentTranscriptCache(createMemoryBackend(), { entryMaxBytes: 50_000, tail: 10 })
    const stored = await cache.putTranscript({ subChatId: "long", chatId: "c1", revision: 3, text: msgs(300, 1_000) })
    expect(stored!.start).toBeGreaterThan(0)
    expect(stored!.total).toBe(300)
    expect(JSON.parse(stored!.text).at(-1).id).toBe("m299")
  })

  it("keeps the meta of a chat and wipes everything on clear", async () => {
    const backend = createMemoryBackend()
    const cache = new PersistentTranscriptCache(backend)
    await cache.putMeta("c1", '{"id":"c1"}')
    await cache.putTranscript(rec("a", 100))
    expect((await cache.getMeta("c1"))?.text).toBe('{"id":"c1"}')
    await cache.clear()
    expect(await cache.getMeta("c1")).toBeNull()
    expect(await cache.getTranscript("a")).toBeNull()
    expect(backend.records.size).toBe(0)
    expect(await cache.size()).toBe(0)
  })

  it("rebuilds its index from the backend (a new run sees the old records and keeps the cap)", async () => {
    const backend = createMemoryBackend()
    const first = new PersistentTranscriptCache(backend, { maxBytes: 2_500 })
    await first.putTranscript(rec("a", 1_000))
    await first.putTranscript(rec("b", 1_000))
    const second = new PersistentTranscriptCache(backend, { maxBytes: 2_500 })
    expect(await second.getTranscript("a")).not.toBeNull()
    await second.putTranscript(rec("c", 1_000))
    expect(await second.size()).toBeLessThanOrEqual(2_500)
    expect((await second.keys()).length).toBe(2)
  })

  it("survives a backend that fails", async () => {
    const broken: CacheBackend = {
      readIndex: async () => { throw new Error("no idb") },
      read: async () => { throw new Error("no idb") },
      write: async () => { throw new Error("no idb") },
      touch: async () => { throw new Error("no idb") },
      remove: async () => { throw new Error("no idb") },
      clear: async () => { throw new Error("no idb") },
    }
    const cache = new PersistentTranscriptCache(broken)
    expect(await cache.putTranscript(rec("a", 10))).toBeNull()
    expect(await cache.getTranscript("a")).toBeNull()
    await expect(cache.clear()).resolves.toBeUndefined()
  })

  it("forgets a record the backend lost", async () => {
    const backend = createMemoryBackend()
    const cache = new PersistentTranscriptCache(backend)
    await cache.putTranscript(rec("a", 10))
    backend.records.delete(recordKey("transcript", "a"))
    expect(await cache.getTranscript("a")).toBeNull()
    expect(await cache.keys()).toEqual([])
  })
})
