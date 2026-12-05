import { describe, expect, it } from "vitest"
import { bytePage, capToolPart, compactMessage, compactPage, cutUtf8, TOOL_PART_FIELD_CAP_BYTES } from "../transcript-compact"

const tool = (id: string, output: unknown, extra: Record<string, unknown> = {}) => ({
  id,
  role: "assistant",
  parts: [{ type: "tool-Read", toolCallId: `${id}-t`, state: "output-available", input: { file_path: "/w/a" }, output, result: output, ...extra }],
})

describe("compactMessage", () => {
  it("replaces tool input/output/result over 4096 bytes with a marker and keeps small ones", () => {
    const big = "x".repeat(10_000)
    const message = compactMessage({
      id: "m",
      role: "assistant",
      parts: [{ type: "tool-Bash", input: { command: big }, output: big, result: "ok" }, { type: "dynamic-tool", output: { rows: [big] } }],
    }) as any
    const bash = message.parts[0]
    expect(bash.input).toMatchObject({ __goraTruncated: true, bytes: JSON.stringify({ command: big }).length })
    expect(bash.input.head).toHaveLength(2000)
    expect(bash.output).toEqual({ __goraTruncated: true, bytes: JSON.stringify(big).length, head: big.slice(0, 2000) })
    expect(bash.result).toBe("ok")
    expect(message.parts[1].output.__goraTruncated).toBe(true)
  })

  it("cuts text and reasoning parts over 64 KB and keeps the first 64 KB", () => {
    const text = "a".repeat(70_000)
    const message = compactMessage({ id: "m", role: "assistant", parts: [{ type: "text", text }, { type: "reasoning", text: "short" }] }) as any
    expect(message.parts[0].text).toHaveLength(65_536)
    expect(message.parts[0].goraTruncated).toMatchObject({ __goraTruncated: true, bytes: 70_000 })
    expect(message.parts[0].goraTruncated.head).toHaveLength(2000)
    expect(message.parts[1]).toEqual({ type: "reasoning", text: "short" })
  })

  it("replaces a data-image payload and keeps an externalized asset id", () => {
    const message = compactMessage({
      id: "m",
      role: "user",
      parts: [
        { type: "data-image", data: { base64Data: "Zm9v".repeat(1000), mediaType: "image/png", filename: "a.png" } },
        { type: "data-image", data: { assetId: "abc12345", mediaType: "image/png" } },
      ],
    }) as any
    expect(message.parts[0].data.base64Data).toEqual({ __goraTruncated: true, bytes: 4000 })
    expect(message.parts[0].data.mediaType).toBe("image/png")
    expect(message.parts[1].data).toEqual({ assetId: "abc12345", mediaType: "image/png" })
  })

  it("returns the same object when nothing is heavy", () => {
    const message = { id: "m", role: "user", parts: [{ type: "text", text: "hi" }] }
    expect(compactMessage(message)).toBe(message)
  })
})

describe("compactPage", () => {
  it("keeps a page with a 20 MB tool output under 600 KB", () => {
    const all = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: `u${i}`, role: "user", parts: [{ type: "text", text: `hello ${i}` }] })),
      tool("huge", "y".repeat(20_000_000)),
      ...Array.from({ length: 5 }, (_, i) => tool(`t${i}`, "z".repeat(50_000))),
    ]
    const page = compactPage(all, { limit: 40 })
    expect(Buffer.byteLength(JSON.stringify(page.messages))).toBeLessThan(600_000)
    expect(page.messages.length).toBe(16)
    expect(page.nextBefore).toBe(page.start)
  })

  it("round-trips through nextBefore down to the first message without gaps", () => {
    const all = Array.from({ length: 50 }, (_, i) => ({ id: `m${i}`, role: "user", parts: [{ type: "text", text: "w".repeat(60_000) }] }))
    const seen: string[] = []
    let before: number | undefined
    let guard = 0
    for (;;) {
      const page = compactPage(all, { before, limit: 40, maxBytes: 200_000 })
      expect(page.messages.length).toBeGreaterThan(0)
      seen.unshift(...page.messages.map((m: any) => m.id))
      if (!page.hasMore) break
      before = page.nextBefore
      if (++guard > 100) throw new Error("no progress")
    }
    expect(seen).toEqual(all.map((m) => m.id))
  })

  it("always returns at least one message even when it alone exceeds maxBytes", () => {
    const all = [{ id: "a", role: "user", parts: [{ type: "text", text: "q".repeat(60_000) }] }]
    const page = compactPage(all, { limit: 40, maxBytes: 1024 })
    expect(page.messages).toHaveLength(1)
    expect(page.hasMore).toBe(false)
  })
})

describe("capToolPart", () => {
  it("caps input, output and result at 256 KiB of text and reports truncation", () => {
    const part = { type: "tool-Bash", input: { command: "ls" }, output: "o".repeat(1_000_000), result: { text: "r".repeat(400_000) } }
    const { part: capped, truncated } = capToolPart(part) as any
    expect(truncated).toBe(true)
    expect(capped.input).toEqual({ command: "ls" })
    expect(Buffer.byteLength(capped.output)).toBe(TOOL_PART_FIELD_CAP_BYTES)
    expect(typeof capped.result).toBe("string")
    expect(Buffer.byteLength(capped.result)).toBeLessThanOrEqual(TOOL_PART_FIELD_CAP_BYTES)
  })

  it("leaves small parts whole", () => {
    const part = { type: "tool-Read", output: "small" }
    expect(capToolPart(part)).toEqual({ part, truncated: false })
  })

  it("never splits a multi-byte character", () => {
    const cut = cutUtf8("я".repeat(10), 5)
    expect(Buffer.byteLength(cut)).toBe(4)
    expect(cut).toBe("яя")
  })
})

describe("compactPage: one giant message", () => {
  it("a message with hundreds of tool parts stays under maxBytes (tight markers, no head)", () => {
    const parts = Array.from({ length: 400 }, (_, i) => ({
      type: "tool-Bash", toolCallId: `t${i}`, state: "output-available", input: { command: "c".repeat(5000) }, output: "o".repeat(9000), result: "o".repeat(9000),
    }))
    const all = [{ id: "m0", role: "user", parts: [{ type: "text", text: "go" }] }, { id: "m1", role: "assistant", parts }]
    const normal = Buffer.byteLength(JSON.stringify(compactMessage(all[1])))
    expect(normal).toBeGreaterThan(524_288)
    const page = compactPage(all, { limit: 40, maxBytes: 524_288 })
    expect(Buffer.byteLength(JSON.stringify(page.messages))).toBeLessThan(524_288)
    expect(page.messages).toHaveLength(2)
    const first = (page.messages[1] as any).parts[0]
    expect(first.output).toEqual({ __goraTruncated: true, bytes: 9002 })
    expect(page.hasMore).toBe(false)
  })

  it("a message that fits after the normal pass keeps its heads", () => {
    const page = compactPage([tool("a", "x".repeat(10_000))], { limit: 40 })
    expect((page.messages[0] as any).parts[0].output.head).toHaveLength(2000)
  })
})

describe("bytePage", () => {
  const msg = (id: string, size: number) => ({ id, role: "user", parts: [{ type: "text", text: "w".repeat(size) }] })

  it("returns whole messages newest first up to maxBytes, at least one", () => {
    const all = [msg("a", 1000), msg("b", 1000), msg("c", 1000), msg("d", 1000)]
    const page = bytePage(all, { limit: 40, maxBytes: 2500 })
    expect(page.messages.map((m) => m.id)).toEqual(["c", "d"])
    expect(page).toMatchObject({ start: 2, total: 4, hasMore: true, nextBefore: 2 })
    expect(page.messages[0]).toBe(all[2])
  })

  it("a single message over maxBytes still comes whole, alone", () => {
    const all = [msg("a", 10), msg("big", 50_000)]
    const page = bytePage(all, { limit: 40, maxBytes: 1024 })
    expect(page.messages.map((m) => m.id)).toEqual(["big"])
    expect(page.messages[0]).toBe(all[1])
  })

  it("respects limit and before, and walks to the start without gaps", () => {
    const all = Array.from({ length: 30 }, (_, i) => msg(`m${i}`, 2000))
    const seen: string[] = []
    let before: number | undefined
    for (let guard = 0; guard < 40; guard++) {
      const page = bytePage(all, { before, limit: 7, maxBytes: 5000 })
      expect(page.messages.length).toBeGreaterThan(0)
      seen.unshift(...page.messages.map((m) => m.id))
      if (!page.hasMore) break
      before = page.nextBefore
    }
    expect(seen).toEqual(all.map((m) => m.id))
  })
})

describe("capToolPart: parts that are not tool calls", () => {
  it("cuts a huge text part to the cap and marks it", () => {
    const { part, truncated } = capToolPart({ type: "text", text: "t".repeat(1_000_000) }) as any
    expect(truncated).toBe(true)
    expect(Buffer.byteLength(part.text)).toBe(TOOL_PART_FIELD_CAP_BYTES)
    expect(part.goraTruncated).toMatchObject({ __goraTruncated: true, bytes: 1_000_000 })
  })

  it("replaces an inline image payload over the cap with a marker", () => {
    const { part, truncated } = capToolPart({ type: "data-image", data: { mediaType: "image/png", base64Data: "A".repeat(400_000) } }) as any
    expect(truncated).toBe(true)
    expect(part.data.mediaType).toBe("image/png")
    expect(part.data.base64Data).toEqual({ __goraTruncated: true, bytes: 400_000 })
  })

  it("drops a data: file url over the cap and any other oversized part to a marker", () => {
    const file = capToolPart({ type: "file", url: "data:image/png;base64," + "A".repeat(400_000) }) as any
    expect(file.truncated).toBe(true)
    expect(file.part.url).toBe("")
    const other = capToolPart({ type: "data-custom", blob: "z".repeat(400_000) }) as any
    expect(other.truncated).toBe(true)
    expect(other.part.type).toBe("data-custom")
    expect(other.part.blob).toBeUndefined()
    expect(other.part.goraTruncated.bytes).toBeGreaterThan(400_000)
  })

  it("leaves small non-tool parts whole", () => {
    const part = { type: "text", text: "hello" }
    expect(capToolPart(part)).toEqual({ part, truncated: false })
  })
})
