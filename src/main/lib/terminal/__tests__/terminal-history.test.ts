import os from "node:os"
import { afterEach, describe, expect, it } from "vitest"
import { ScrollbackBuffer } from "../scrollback"
import { TerminalManager } from "../manager"

describe("ScrollbackBuffer.snapshot(maxChars)", () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${String(i).padStart(4, "0")}\r\n`).join("")

  it("returns everything when nothing is asked or the buffer is smaller", () => {
    const b = new ScrollbackBuffer(10_000)
    b.append(lines(10))
    expect(b.snapshot().data).toBe(lines(10))
    expect(b.snapshot(1_000_000).data).toBe(lines(10))
  })

  it("returns the newest part cut at a line start, with the same stream offset", () => {
    const b = new ScrollbackBuffer(10_000)
    b.append(lines(100))
    const full = b.snapshot()
    const part = b.snapshot(200)
    expect(part.end).toBe(full.end)
    expect(part.data.length).toBeLessThanOrEqual(200)
    expect(part.data.length).toBeGreaterThan(100)
    expect(part.data.startsWith("line ")).toBe(true)
    expect(full.data.endsWith(part.data)).toBe(true)
  })

  it("returns nothing for zero", () => {
    const b = new ScrollbackBuffer(1000)
    b.append("abc\r\n")
    expect(b.snapshot(0).data).toBe("")
  })

  it("keeps a full-screen app's alternate screen when its start was cut off", () => {
    const b = new ScrollbackBuffer(100_000)
    b.append("\x1b[?1049h" + lines(200))
    expect(b.snapshot(300).data.startsWith("\x1b[?1049h")).toBe(true)
  })

  it("does not start inside an escape sequence when there is no newline to snap to (a progress bar)", () => {
    const b = new ScrollbackBuffer(100_000)
    b.append("x".repeat(100) + "\x1b[38;5;196m" + "y".repeat(50))
    // the cut falls after "\x1b[38;" of the 12-character sequence
    expect(b.snapshot(57).data).toBe("y".repeat(50))
    b.clear()
    b.append("x".repeat(100) + "\x1b]0;a title\x07" + "y".repeat(50))
    expect(b.snapshot(55).data).toBe("y".repeat(50))
  })

  it("keeps application cursor keys, mouse mode and bracketed paste a full-screen app set before the cut", () => {
    const b = new ScrollbackBuffer(100_000)
    b.append("\x1b[?1049h\x1b[?1h\x1b[?1000;1006h\x1b[?2004h" + lines(200))
    const data = b.snapshot(300).data
    expect(data.startsWith("\x1b[?1049h\x1b[?1h\x1b[?1000h\x1b[?1006h\x1b[?2004h")).toBe(true)
    // a mode switched off again before the cut is not restored
    const c = new ScrollbackBuffer(100_000)
    c.append("\x1b[?1000h\x1b[?1000l" + lines(200))
    expect(c.snapshot(300).data.startsWith("line ")).toBe(true)
  })

  it("does not start in the middle of a surrogate pair", () => {
    const b = new ScrollbackBuffer(1000)
    b.append("x" + "\u{1F600}".repeat(10))
    const data = b.snapshot(5).data
    const first = data.charCodeAt(0)
    expect(first >= 0xdc00 && first <= 0xdfff).toBe(false)
  })
})

describe("createOrAttach history size", () => {
  const managers: TerminalManager[] = []
  afterEach(async () => { for (const m of managers.splice(0)) await m.cleanup() })

  it("sends a bounded history and no duplicate copy when the renderer asks, everything otherwise", async () => {
    const m = new TerminalManager()
    managers.push(m)
    const paneId = "p-history"
    await m.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    m.write({ paneId, data: "seq 1 3000\n" })
    await new Promise<void>((resolve, reject) => {
      const t0 = Date.now()
      const poll = () => {
        const end = m.outputEnd(paneId)
        if (end > 15_000) return resolve()
        if (Date.now() - t0 > 15_000) return reject(new Error("no output"))
        setTimeout(poll, 50)
      }
      poll()
    })
    const legacy = await m.createOrAttach({ paneId, cwd: os.tmpdir() })
    expect(legacy.serializedState).toBe(legacy.scrollback)
    const bounded = await m.createOrAttach({ paneId, cwd: os.tmpdir(), historyChars: 2000 })
    expect(bounded.scrollback.length).toBeLessThanOrEqual(2000)
    expect(bounded.serializedState).toBe("")
    expect(bounded.offset).toBe(legacy.offset)
    expect(legacy.scrollback.endsWith(bounded.scrollback)).toBe(true)
  })
})
