/**
 * Native (SQLite json_each / json_extract) paging of huge transcript rows against the in-memory implementation,
 * and the compact page's guarantee: ANY single oversize message or part (30 MB and more) ends up under `maxBytes`
 * and stays readable through `getSubChatToolPart` slices. better-sqlite3 is built for Electron's ABI: run with `npm test`.
 */
import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { compactPage, compactPagePrecompacted, precompactMessages, bytePage, sliceText, fieldTextOf, utf8Bytes, DEFAULT_COMPACT_PAGE_BYTES, type SliceField } from "../transcript-compact"
import {
  bytePageNative, ColdReadGate, compactPageNative, countMessages, clearSliceCaches, fieldSliceNative, fieldSliceParsed, forEachMessage, PageMemo,
  plainPageNative, readTranscriptHead, toolPartNative, TranscriptBusyError,
} from "../transcript-slice"

let db: Database.Database
beforeEach(() => {
  clearSliceCaches()
  db = new Database(":memory:")
  db.exec("CREATE TABLE sub_chats (id TEXT PRIMARY KEY, messages TEXT NOT NULL DEFAULT '[]', message_revision INTEGER NOT NULL DEFAULT 0)")
})
afterEach(() => db.close())

const put = (id: string, messages: unknown[]) => db.prepare("INSERT OR REPLACE INTO sub_chats (id, messages, message_revision) VALUES (?, ?, 1)").run(id, JSON.stringify(messages))
const headOf = (id: string) => readTranscriptHead(db, id)!
const text = (id: string, role: string, t: string) => ({ id, role, parts: [{ type: "text", text: t }] })
const tool = (id: string, output: unknown, extra: Record<string, unknown> = {}) => ({
  id, role: "assistant", parts: [{ type: "text", text: "ok" }, { type: "tool-Bash", toolCallId: `tc-${id}`, state: "result", input: { command: "ls" }, output, ...extra }],
  metadata: { createdAt: 1, provider: "claude-code" },
})
const json = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

function mixed(count: number): unknown[] {
  return Array.from({ length: count }, (_, i) => {
    if (i % 7 === 3) return tool(`m${i}`, "o".repeat(i % 2 ? 9_000 : 300_000))
    if (i % 11 === 5) return { id: `m${i}`, role: "assistant", parts: [{ type: "step-start" }, { type: "data-secret-captured", data: { names: [{ name: "KEY", scope: "chat", last4: "1234" }] } }, { type: "text", text: `ответ ${i} ` + "я".repeat(70_000) }] }
    return text(`m${i}`, i % 2 ? "assistant" : "user", `текст ${i} ` + "w".repeat((i * 37) % 3000))
  })
}

describe("native pages equal the in-memory pages", () => {
  const all = mixed(120)
  beforeEach(() => put("s", all))

  it("compact: same messages, start, total, hasMore for several windows and budgets", () => {
    for (const input of [
      { limit: 40 }, { limit: 200 }, { limit: 7, maxBytes: 4096 }, { limit: 40, before: 80, maxBytes: 200_000 },
      { limit: 40, before: 3 }, { limit: 40, before: 0 }, { limit: 40, before: 999 }, { limit: 200, maxBytes: 1024 },
    ]) {
      const expected = compactPage(all, input)
      const actual = compactPageNative(db, "s", headOf("s"), input)
      expect(actual, JSON.stringify(input)).toEqual(expected)
    }
  })

  it("compact: walking nextBefore down visits every message once", () => {
    const seen: string[] = []
    let before: number | undefined
    for (let guard = 0; guard < 200; guard++) {
      const page = compactPageNative(db, "s", headOf("s"), { before, limit: 40, maxBytes: 100_000 })
      seen.unshift(...page.messages.map((m: any) => m.id))
      if (!page.hasMore) break
      before = page.nextBefore
    }
    expect(seen).toEqual(all.map((m: any) => m.id))
  })

  it("byte page and plain page", () => {
    for (const input of [{ limit: 40, maxBytes: 50_000 }, { limit: 5, maxBytes: 1_000_000 }, { limit: 40, before: 50, maxBytes: 4096 }]) {
      const expected = bytePage(all, input)
      const actual = bytePageNative(db, "s", headOf("s"), input)
      expect(actual.messages.map((m: any) => m.id)).toEqual(expected.messages.map((m: any) => m.id))
      expect(actual).toMatchObject({ start: expected.start, total: expected.total, hasMore: expected.hasMore, nextBefore: expected.nextBefore })
    }
    const plain = plainPageNative(db, "s", headOf("s"), { limit: 5 })
    expect(plain).toMatchObject({ start: 115, total: 120, hasMore: true, nextBefore: 115 })
    expect(plain.messages).toEqual(all.slice(115))
  })

  it("the message count is remembered per revision and size", () => {
    expect(countMessages(db, "s", headOf("s"))).toBe(120)
    db.prepare("UPDATE sub_chats SET messages = ?, message_revision = 2 WHERE id = 's'").run(JSON.stringify(all.slice(0, 10)))
    expect(countMessages(db, "s", headOf("s"))).toBe(10)
  })
})

describe("a single oversize message never makes a page exceed maxBytes (30 MB and more)", () => {
  const MB = 1024 * 1024
  const shapes: Array<[string, () => unknown]> = [
    ["a 30 MB text part", () => text("big", "assistant", "t".repeat(30 * MB))],
    ["a 30 MB tool output", () => tool("big", "o".repeat(30 * MB))],
    ["a 30 MB tool output as an object", () => tool("big", { stdout: "o".repeat(30 * MB) })],
    ["a 30 MB unknown part type", () => ({ id: "big", role: "assistant", parts: [{ type: "text", text: "a" }, { type: "data-whatever", data: { blob: "b".repeat(30 * MB) } }] })],
    ["a 30 MB errorText on a tool part", () => tool("big", "small", { state: "output-error", errorText: "e".repeat(30 * MB) })],
    ["30 MB of providerMetadata on a tool part", () => tool("big", "small", { callProviderMetadata: { custom: { acp: { rawArgs: "r".repeat(30 * MB) } } } })],
    ["30 MB of message metadata", () => ({ ...tool("big", "x"), metadata: { createdAt: 5, provider: "kimi", trace: "m".repeat(30 * MB) } })],
    ["a 30 MB extra key on the message", () => ({ ...tool("big", "x"), blob: "x".repeat(30 * MB) })],
    ["200 000 small parts", () => ({ id: "big", role: "assistant", parts: Array.from({ length: 200_000 }, (_, i) => ({ type: "text", text: `p${i}`.padEnd(120, ".") })) })],
    ["a 30 MB inline image", () => ({ id: "big", role: "user", parts: [{ type: "data-image", data: { base64Data: "A".repeat(30 * MB), mediaType: "image/png" } }] })],
  ]

  for (const [name, make] of shapes) {
    it(`${name}: in-memory and native pages stay under maxBytes, ids intact`, () => {
      const all = [text("first", "user", "hello"), make(), text("last", "user", "thanks")]
      put("s", all)
      for (const maxBytes of [1024, 4096, 65_536, DEFAULT_COMPACT_PAGE_BYTES]) {
        for (const before of [undefined, 2]) {
          const input = { limit: 40, maxBytes, before }
          const memory = { ...compactPage(all, input), revision: 1 }
          const native = { ...compactPageNative(db, "s", headOf("s"), input), revision: 1 }
          expect(json(memory), `memory ${maxBytes}`).toBeLessThanOrEqual(maxBytes)
          expect(json(native), `native ${maxBytes}`).toBeLessThanOrEqual(maxBytes)
          expect(native.messages.map((m: any) => m.id)).toEqual(memory.messages.map((m: any) => m.id))
          expect(native.start).toBe(memory.start)
        }
      }
    }, 120_000)
  }

  it("the replacement says what it replaced, and the original is readable in slices", () => {
    const original = "tool output ключ ".repeat(2 * MB / 16)
    const all = [text("a", "user", "x"), tool("big", original), tool("big2", "z".repeat(300))]
    put("s", all)
    const page = compactPageNative(db, "s", headOf("s"), { limit: 40, maxBytes: 8192 })
    const big = page.messages.find((m: any) => m.id === "big") as any
    expect(big.parts[1].output.__goraTruncated).toBe(true)
    expect(big.parts[1].output.bytes).toBeGreaterThan(2 * MB)
    // read the whole output through slices, natively and from the parsed transcript: same text
    const read = (nextSlice: (offset: number) => ReturnType<typeof fieldSliceNative>) => {
      let text = ""
      let offset = 0
      for (let guard = 0; guard < 100; guard++) {
        const slice = nextSlice(offset)!
        expect(slice.offset).toBe(offset)
        text += slice.text
        if (slice.nextOffset === null) break
        offset = slice.nextOffset
      }
      return text
    }
    const native = read((offset) => fieldSliceNative(db, "s", { messageIndex: 1, partIndex: 1, field: "output", offset, length: 300_000 }))
    const parsed = read((offset) => fieldSliceParsed(all[1], { partIndex: 1, field: "output", offset, length: 300_000 }))
    expect(native).toBe(original)
    expect(parsed).toBe(original)
  })

  it("a part that replaced an unknown type is readable as its JSON; metadata and the whole message too", () => {
    const all = [{ id: "m", role: "assistant", parts: [{ type: "text", text: "a" }, { type: "data-x", payload: "q".repeat(300_000) }], metadata: { k: "v".repeat(50_000) } }]
    put("s", all)
    const page = compactPageNative(db, "s", headOf("s"), { limit: 10, maxBytes: 8192 })
    const message = page.messages[0] as any
    expect(message.parts[1]).toMatchObject({ type: "data-x", goraTruncated: { __goraTruncated: true, field: "part" } })
    expect(message.metadata.goraTruncated).toMatchObject({ field: "metadata" })
    for (const [field, partIndex] of [["part", 1], ["metadata", undefined], ["message", undefined]] as Array<[SliceField, number | undefined]>) {
      const slice = fieldSliceNative(db, "s", { messageIndex: 0, partIndex, field, offset: 0, length: 1_000_000 })!
      expect(slice.nextOffset).toBeNull()
      expect(JSON.parse(slice.text)).toEqual(JSON.parse(fieldTextOf(all[0], partIndex, field)!))
    }
    expect(fieldSliceNative(db, "s", { messageIndex: 0, partIndex: 9, field: "part", offset: 0, length: 10 })).toBeNull()
    expect(fieldSliceNative(db, "s", { messageIndex: 5, field: "message", offset: 0, length: 10 })).toBeNull()
  })

  it("a message over the hard limit is a stub that is never parsed", () => {
    const all = [text("a", "user", "x"), { id: "huge", role: "assistant", parts: [{ type: "text", text: "h".repeat(3 * MB) }] }]
    put("s", all)
    const page = compactPageNative(db, "s", headOf("s"), { limit: 40 }, 1 * MB)
    expect(page.messages.map((m: any) => m.id)).toEqual(["a", "huge"])
    expect((page.messages[1] as any).parts[0].goraTruncated).toMatchObject({ field: "message", bytes: expect.any(Number) })
    const part = toolPartNative(db, "s", 1, 0)
    expect(part?.truncated).toBe(true)
  })
})

describe("slices", () => {
  it("count code points, never split a surrogate pair, and report the next offset", () => {
    const full = "a😀b😀c😀d"
    const first = sliceText(full, 0, 3)
    expect(first).toMatchObject({ text: "a😀b", offset: 0, length: 3, totalChars: 7, nextOffset: 3 })
    const second = sliceText(full, 3, 10)
    expect(second).toMatchObject({ text: "😀c😀d", offset: 3, length: 4, totalChars: 7, nextOffset: null })
    put("s", [{ id: "m", role: "assistant", parts: [{ type: "tool-X", output: full }] }])
    expect(fieldSliceNative(db, "s", { messageIndex: 0, partIndex: 0, field: "output", offset: 3, length: 10 })).toMatchObject({ text: "😀c😀d", offset: 3, length: 4, totalChars: 7, nextOffset: null })
    expect(fieldSliceNative(db, "s", { messageIndex: 0, partIndex: 0, field: "output", offset: 0, length: 3 })).toMatchObject({ text: "a😀b", nextOffset: 3, totalBytes: utf8Bytes(full) })
  })

  it("an offset past the end is an empty last slice", () => {
    expect(sliceText("abc", 10, 5)).toMatchObject({ text: "", nextOffset: null, totalChars: 3 })
  })
})

describe("ColdReadGate", () => {
  it("runs one at a time and lets the event loop breathe between reads", async () => {
    const gate = new ColdReadGate()
    const order: string[] = []
    let ticks = 0
    const timer = setInterval(() => { ticks += 1 }, 1)
    const slow = (name: string) => () => { const until = Date.now() + 15; while (Date.now() < until); order.push(name); return name }
    const results = await Promise.all([gate.run("a", slow("a")), gate.run("b", slow("b")), gate.run("c", slow("c"))])
    clearInterval(timer)
    expect(results).toEqual(["a", "b", "c"])
    expect(order).toEqual(["a", "b", "c"])
    expect(ticks).toBeGreaterThan(0)
  })

  it("identical requests share one read", async () => {
    const gate = new ColdReadGate()
    let runs = 0
    const [a, b] = await Promise.all([gate.run("same", () => { runs += 1; return { n: runs } }), gate.run("same", () => { runs += 1; return { n: runs } })])
    expect(runs).toBe(1)
    expect(a).toBe(b)
    // after it finished, the same key reads again
    await gate.run("same", () => { runs += 1 })
    expect(runs).toBe(2)
  })

  it("refuses at once when the queue is full, and a waiter that waited too long gets the retryable error", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    const gate = new ColdReadGate({ maxQueue: 1, maxWaitMs: 30, yieldToLoop: () => held })
    const first = gate.run("1", () => "one")
    const second = gate.run("2", () => "two")
    await expect(gate.run("3", () => "three")).rejects.toBeInstanceOf(TranscriptBusyError)
    await expect(second).rejects.toBeInstanceOf(TranscriptBusyError)
    release()
    await expect(first).resolves.toBe("one")
  })

  it("a task that throws rejects only its own request", async () => {
    const gate = new ColdReadGate()
    const bad = gate.run("bad", () => { throw new Error("boom") })
    const good = gate.run("good", () => 1)
    await expect(bad).rejects.toThrow("boom")
    await expect(good).resolves.toBe(1)
  })
})

describe("PageMemo", () => {
  it("keeps recent small pages under its budget and ignores big ones", () => {
    const memo = new PageMemo(1000)
    memo.set("a", 1, 200)
    memo.set("b", 2, 200)
    memo.set("big", 3, 900)
    expect(memo.get("big")).toBeUndefined()
    expect(memo.get("a")).toBe(1)
    for (let i = 0; i < 10; i++) memo.set(`k${i}`, i, 240)
    expect(memo.get("a")).toBeUndefined()
    expect(memo.get("k9")).toBe(9)
  })
})

describe("forEachMessage", () => {
  it("streams only the window, in order", () => {
    put("s", Array.from({ length: 10 }, (_, i) => text(`m${i}`, "user", `t${i}`)))
    const seen: number[] = []
    forEachMessage(db, "s", 3, 6, (row) => seen.push(row.index))
    expect(seen).toEqual([3, 4, 5])
  })
})

describe("precompacted pages (rows of giant messages)", () => {
  it("assemble exactly the page compactPage builds, for the 30 MB shapes too", () => {
    const MB = 1024 * 1024
    const all = [...mixed(40), tool("big", "o".repeat(30 * MB)), text("x", "user", "after"), { id: "wide", role: "assistant", parts: [{ type: "data-q", data: "q".repeat(3 * MB) }, { type: "text", text: "t" }] }]
    const items = precompactMessages(all)
    for (const input of [{ limit: 40 }, { limit: 200, maxBytes: 1024 }, { limit: 7, maxBytes: 4096, before: 30 }, { limit: 40, before: 41, maxBytes: 65_536 }, { limit: 5, before: 0 }]) {
      // a whole-message / dropped-tail marker reports an estimate of the original size, everything else is identical
      const flat = (page: unknown) => JSON.parse(JSON.stringify(page).replace(/("field":"(?:message|parts-tail)"[^}]*?"bytes":)\d+|("bytes":)\d+(,"field":"(?:message|parts-tail)")/g, "$1$2 0$3"))
      expect(flat(compactPagePrecompacted(items, input)), JSON.stringify(input)).toEqual(flat(compactPage(all, input)))
    }
  })
})
