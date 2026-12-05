import { describe, expect, it } from "vitest"
import { sanitizePerfEvent } from "./perf-log"

describe("performance log redaction", () => {
  it("keeps timings, sizes, names and ids", () => {
    expect(sanitizePerfEvent({ t: 1_700_000_000_000.4, kind: "longtask", ms: 412.6, view: "workspace", subChatId: "sc_9f2a-1", messageBytes: 5_300_000 })).toEqual({
      t: 1_700_000_000_000, kind: "longtask", ms: 413, view: "workspace", subChatId: "sc_9f2a-1", messageBytes: 5_300_000,
    })
  })

  it("drops message text, file contents, typed keys and tokens, whatever field they arrive in", () => {
    const event = sanitizePerfEvent({
      t: 1, kind: "event", event: "keydown", ms: 180,
      key: "p", code: "KeyP", data: "p",
      text: "rm -rf ~/secret project", content: "file body\nsecond line", message: { parts: [{ text: "hello" }] },
      token: "sk-ant-api03-abcdef", authorization: "Bearer abc.def.ghi",
      // A field that may hold a name is still refused text: spaces, quotes, newlines, length.
      view: "my secret note", target: "ls -la\n", fn: "a".repeat(65), subChatId: "{\"text\":\"hi\"}",
    })
    expect(event).toEqual({ t: 1, kind: "event", event: "keydown", ms: 180 })
    const line = JSON.stringify(event)
    for (const leaked of ["KeyP", "secret", "file body", "hello", "sk-ant", "Bearer", "ls -la", "aaaa"]) expect(line).not.toContain(leaked)
  })

  it("refuses numbers that are not finite and numbers passed as text", () => {
    expect(sanitizePerfEvent({ t: 5, kind: "stall", ms: Number.NaN, max: Number.POSITIVE_INFINITY, n: "12" })).toEqual({ t: 5, kind: "stall" })
  })

  it("refuses anything that is not an event", () => {
    for (const raw of [null, undefined, "longtask", 42, [], [{ kind: "x" }], {}, { kind: "two words" }, { kind: 7 }]) expect(sanitizePerfEvent(raw)).toBeNull()
  })

  it("stamps an event that has no usable time", () => {
    const before = Date.now()
    const event = sanitizePerfEvent({ kind: "start", t: Number.MAX_VALUE })!
    expect(event.t).toBeGreaterThanOrEqual(before)
    expect(event.t).toBeLessThanOrEqual(Date.now())
  })
})
