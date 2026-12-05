import os from "node:os"
import { afterEach, describe, expect, it } from "vitest"
import { TerminalManager } from "../manager"

// Real PTYs (node-pty runs on Electron's Node here, see vitest.config.ts).
const managers: TerminalManager[] = []
function manager(): TerminalManager {
  const m = new TerminalManager()
  managers.push(m)
  return m
}
afterEach(async () => {
  for (const m of managers.splice(0)) await m.cleanup()
})

const waitFor = async (check: () => boolean, ms = 5000) => {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 10))
  }
}

function collect(m: TerminalManager, paneId: string) {
  const chunks: { data: string; end: number }[] = []
  m.on(`data:${paneId}`, (data: string, end: number) => chunks.push({ data, end }))
  return chunks
}

describe("terminal session over a real PTY", () => {
  it("tags every chunk with a running offset and returns the scrollback to a later attach", async () => {
    const m = manager()
    const paneId = "p-scrollback"
    const chunks = collect(m, paneId)
    const first = await m.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    expect(first).toMatchObject({ isNew: true, scrollback: "", offset: 0 })
    m.write({ paneId, data: "echo scroll-marker-1\n" })
    await waitFor(() => chunks.map((c) => c.data).join("").includes("scroll-marker-1\r\n"))

    let total = 0
    for (const chunk of chunks) {
      total += chunk.data.length
      expect(chunk.end).toBe(total)
    }

    const again = await m.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    expect(again.isNew).toBe(false)
    expect(again.scrollback).toBe(chunks.map((c) => c.data).join(""))
    expect(again.offset).toBe(total)
    expect(again.serializedState).toBe(again.scrollback)

    m.clearScrollback({ paneId })
    const cleared = await m.createOrAttach({ paneId, cwd: os.tmpdir() })
    expect(cleared.scrollback).toBe("")
    expect(cleared.offset).toBe(total)
  })

  it("ignores a serialized state uploaded by an older renderer", async () => {
    const m = manager()
    const paneId = "p-detach"
    await m.createOrAttach({ paneId, cwd: os.tmpdir() })
    m.detach({ paneId, serializedState: "STALE" })
    const again = await m.createOrAttach({ paneId, cwd: os.tmpdir() })
    expect(again.scrollback).not.toContain("STALE")
  })

  it("batches a flood into far fewer chunks than reads and delivers all of it before exit", async () => {
    const m = manager()
    const paneId = "p-flood"
    const chunks = collect(m, paneId)
    let exited = false
    let dataAfterExit = false
    m.on(`exit:${paneId}`, () => {
      exited = true
    })
    m.on(`data:${paneId}`, () => {
      if (exited) dataAfterExit = true
    })
    await m.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    m.write({ paneId, data: "seq 1 50000; echo flood-done; exit\n" })
    await waitFor(() => exited, 20000)
    const text = chunks.map((c) => c.data).join("")
    expect(text).toContain("50000\r\n")
    expect(text).toContain("flood-done")
    expect(dataAfterExit).toBe(false)
    // 50,000 lines are ~19,000 PTY reads unbatched
    expect(chunks.length).toBeLessThan(2000)
  })

  it("stops reading the PTY while paused and runs again when the last pauser resumes", async () => {
    const m = manager()
    const paneId = "p-pause"
    const chunks = collect(m, paneId)
    await m.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    m.write({ paneId, data: "yes pause-test\n" })
    await waitFor(() => chunks.length > 3)

    const a = Symbol("a")
    const b = Symbol("b")
    m.pause(paneId, a)
    m.pause(paneId, b)
    await new Promise((r) => setTimeout(r, 300)) // let what was already read drain
    const frozen = chunks.length
    await new Promise((r) => setTimeout(r, 400))
    expect(chunks.length).toBe(frozen)

    m.resume(paneId, a)
    await new Promise((r) => setTimeout(r, 300))
    expect(chunks.length).toBe(frozen) // b still holds it

    m.resume(paneId, b)
    await waitFor(() => chunks.length > frozen + 3)

    // Ctrl+C still reaches the shell while it is flooding and paused
    m.pause(paneId, a)
    await new Promise((r) => setTimeout(r, 200))
    m.write({ paneId, data: "\x03" })
    m.resume(paneId, a)
    await new Promise((r) => setTimeout(r, 300))
    m.write({ paneId, data: "echo after-interrupt\n" })
    await waitFor(() => chunks.map((c) => c.data).join("").includes("after-interrupt\r\n"), 8000)
  })

  it("keeps a shell restarted under the same pane id when the old session's cleanup timer fires", async () => {
    const m = manager()
    const paneId = "p-restart"
    await m.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    let exited = false
    m.once(`exit:${paneId}`, () => (exited = true))
    m.write({ paneId, data: "exit\n" })
    await waitFor(() => exited)
    const restarted = await m.createOrAttach({ paneId, cwd: os.tmpdir(), cols: 80, rows: 24 })
    expect(restarted.isNew).toBe(true)
    // the 5 s cleanup of the first session must not take the new one with it
    await new Promise((r) => setTimeout(r, 5300))
    expect(m.getSession(paneId)?.isAlive).toBe(true)
    expect(() => m.write({ paneId, data: "echo still-here\n" })).not.toThrow()
  }, 15000)
})
