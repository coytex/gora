import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { afterEach, describe, expect, it } from "vitest"
import { PERF_BATCH_MAX, PERF_SUSPEND_MS } from "../../../shared/perf-log"
import { LOOP_MAX_MS, LOOP_P99_MS, LOOP_RESOLUTION_MS, PERF_LOG_FILES, PERF_LOG_MAX_BYTES, createPerfLogWriter, describeLoopDelay, writeRendererBatch } from "./perf-log"

const directories: string[] = []
async function logDir() {
  const dir = await mkdtemp(join(tmpdir(), "gora-perf-log-"))
  directories.push(dir)
  // A folder that does not exist yet, as on first launch.
  return join(dir, "Logs", "Gora")
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const lines = async (file: string) => (await readFile(file, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>)

describe("performance log file", () => {
  it("writes one JSON line per event, with its source and time", async () => {
    const writer = createPerfLogWriter({ dir: await logDir() })
    writer.write("main", { t: Date.UTC(2026, 10, 10, 20, 13, 55, 120), kind: "main-loop", p99: 412.4, max: 733, mean: 3 })
    writer.write("renderer", { t: Date.UTC(2026, 10, 10, 20, 13, 56), kind: "longtask", ms: 640, view: "workspace" }, 7)
    await writer.flush()
    expect(await lines(writer.file)).toEqual([
      { t: "2026-11-10T20:13:55.120Z", src: "main", kind: "main-loop", p99: 412, max: 733, mean: 3 },
      { t: "2026-11-10T20:13:56.000Z", src: "renderer", kind: "longtask", ms: 640, view: "workspace", wc: 7 },
    ])
    expect(writer.file.endsWith(join("Logs", "Gora", "perf.log"))).toBe(true)
  })

  it("keeps message text, file contents, typed keys and tokens out of the file even when a renderer sends them", async () => {
    const writer = createPerfLogWriter({ dir: await logDir() })
    writeRendererBatch(
      writer,
      {
        type: "batch",
        events: [
          { t: 1, kind: "event", event: "keydown", ms: 180, key: "p", text: "the user's message", content: "file body", token: "sk-ant-api03-abcdef", view: "a note title with spaces" },
          { kind: "note", message: "free text" },
          "not an event",
          { kind: "longtask", ms: 300, subChatId: "sc_1", messageBytes: 2048, nested: { text: "hidden" } },
        ],
      },
      3,
    )
    await writer.flush()
    const text = await readFile(writer.file, "utf8")
    for (const leaked of ["user's message", "file body", "sk-ant", "note title", "free text", "not an event", "hidden", "\"key\""]) expect(text).not.toContain(leaked)
    expect((await lines(writer.file)).map(({ t: _t, ...rest }) => rest)).toEqual([
      { src: "renderer", kind: "event", event: "keydown", ms: 180, wc: 3 },
      { src: "renderer", kind: "note", wc: 3 },
      { src: "renderer", kind: "longtask", ms: 300, subChatId: "sc_1", messageBytes: 2048, wc: 3 },
    ])
  })

  it("ignores a batch that is not one, and reads no more than a batch may hold", async () => {
    const writer = createPerfLogWriter({ dir: await logDir() })
    for (const message of [null, undefined, "batch", { type: "batch" }, { type: "batch", events: "x" }]) writeRendererBatch(writer, message, 1)
    writeRendererBatch(writer, { type: "batch", events: Array.from({ length: 5_000 }, () => ({ kind: "longtask", ms: 100 })) }, 1)
    await writer.flush()
    expect(await lines(writer.file)).toHaveLength(PERF_BATCH_MAX + 1)
  })

  it("rotates by size and keeps three files", async () => {
    const maxBytes = 4_096
    const writer = createPerfLogWriter({ dir: await logDir(), maxBytes })
    let written = 0
    // Enough for six files' worth: the three oldest must be gone.
    for (let round = 0; round < 60; round++) {
      for (let n = 0; n < 8; n++) writer.write("main", { t: 1_700_000_000_000 + written, kind: "longtask", ms: written++ })
      await writer.flush()
    }
    const files = (await readdir(writer.dir)).sort()
    expect(files).toEqual(["perf.log", "perf.log.1", "perf.log.2"])
    expect(files).toHaveLength(PERF_LOG_FILES)
    for (const name of files) expect((await stat(join(writer.dir, name))).size).toBeLessThanOrEqual(maxBytes)
    // Oldest to newest reads as one unbroken tail ending with the last event written.
    const kept = [...(await lines(`${writer.file}.2`)), ...(await lines(`${writer.file}.1`)), ...(await lines(writer.file))].map((line) => line.ms as number)
    expect(kept.at(-1)).toBe(written - 1)
    expect(kept).toEqual(Array.from({ length: kept.length }, (_, index) => kept[0]! + index))
    expect(kept[0]).toBeGreaterThan(0)
    expect(PERF_LOG_MAX_BYTES).toBe(2 * 1024 * 1024)
  })

  it("continues a file left by the previous run, and rotates it when it is already full", async () => {
    const dir = await logDir()
    const first = createPerfLogWriter({ dir, maxBytes: 200 })
    first.write("main", { t: 1, kind: "start" })
    await first.flush()
    const second = createPerfLogWriter({ dir, maxBytes: 200 })
    second.write("main", { t: 2, kind: "start" })
    await second.flush()
    expect((await lines(second.file)).map((line) => line.t)).toEqual(["1970-01-01T00:00:00.001Z", "1970-01-01T00:00:00.002Z"])
    await writeFile(second.file, "x".repeat(199))
    const third = createPerfLogWriter({ dir, maxBytes: 200 })
    third.write("main", { t: 3, kind: "start" })
    await third.flush()
    expect(await lines(third.file)).toHaveLength(1)
    expect(await readFile(`${third.file}.1`, "utf8")).toBe("x".repeat(199))
  })

  it("flushSync writes what is pending, for quit", async () => {
    const writer = createPerfLogWriter({ dir: await logDir() })
    writer.write("main", { t: 1, kind: "start", pid: 42 })
    writer.flushSync()
    expect(await lines(writer.file)).toEqual([{ t: "1970-01-01T00:00:00.001Z", src: "main", kind: "start", pid: 42 }])
  })

  it("never throws when the folder cannot be written", async () => {
    // A file where the folder should be.
    const root = await mkdtemp(join(tmpdir(), "gora-perf-log-"))
    directories.push(root)
    await writeFile(join(root, "Logs"), "not a folder")
    const writer = createPerfLogWriter({ dir: join(root, "Logs", "Gora") })
    writer.write("main", { kind: "start" })
    await expect(writer.flush()).resolves.toBeUndefined()
    writer.write("main", { kind: "start" })
    expect(() => writer.flushSync()).not.toThrow()
  })
})

describe("main-process event-loop delay", () => {
  const ns = (ms: number) => (ms + LOOP_RESOLUTION_MS) * 1e6
  const histogram = (p99: number, max: number, mean = 1) => ({ max: ns(max), mean: ns(mean), percentile: () => ns(p99) })

  it("says nothing about a quiet window", () => {
    expect(describeLoopDelay(histogram(2, 30))).toBeNull()
    expect(describeLoopDelay(histogram(LOOP_P99_MS - 1, LOOP_MAX_MS - 1))).toBeNull()
    // An empty histogram (no samples yet).
    expect(describeLoopDelay({ max: 0, mean: Number.NaN, percentile: () => 0 })).toBeNull()
  })

  it("reports a window whose p99 or worst delay crossed the threshold, net of the sampling interval", () => {
    expect(describeLoopDelay(histogram(LOOP_P99_MS, 60, 12))).toEqual({ kind: "main-loop", p99: LOOP_P99_MS, max: 60, mean: 12 })
    expect(describeLoopDelay(histogram(3, 730, 4))).toEqual({ kind: "main-loop", p99: 3, max: 730, mean: 4 })
  })

  it("a gap of a minute or more is the machine waking up", () => {
    expect(describeLoopDelay(histogram(10, PERF_SUSPEND_MS + 5))).toEqual({ kind: "resume", ms: PERF_SUSPEND_MS + 5 })
  })

  it("sees a real 300 ms block of this thread (benchmark)", async () => {
    const loop = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS })
    loop.enable()
    await new Promise((resolve) => setTimeout(resolve, 200))
    const until = Date.now() + 300
    while (Date.now() < until) {
      // busy
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
    loop.disable()
    const delay = describeLoopDelay(loop)
    console.log(`[perf-log bench] 300 ms block seen as ${JSON.stringify(delay)}`)
    expect(delay?.kind).toBe("main-loop")
    // The block is under-read by at most one sampling interval.
    expect(delay!.max!).toBeGreaterThanOrEqual(300 - LOOP_RESOLUTION_MS - 10)
  })
})
