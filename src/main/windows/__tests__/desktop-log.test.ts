/**
 * The desktop diagnostics log (main.log): console tee with stacks, size
 * rotation, renderer / child-process events, and what must never be written
 * (tokens, key-shaped strings, URL query strings, long dumps).
 */
import { EventEmitter } from "node:events"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  connectionLine,
  createLogFile,
  MAX_ENTRY_CHARS,
  redactLogText,
  teeConsole,
  watchApp,
  watchWebContents,
  type LogFile,
} from "../desktop-log"

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-main-log-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const read = (path: string) => readFileSync(path, "utf8")
const at = (iso: string) => () => new Date(iso)

describe("main.log file", () => {
  it("creates the folder and appends timestamped entries", () => {
    const path = join(dir, "Logs", "Gora", "main.log")
    const file = createLogFile({ path, now: at("2026-11-10T07:00:00.000Z") })
    file.write("LOG", "[App] Starting Gora...")
    file.write("ERROR", "[App] Uncaught exception: boom")
    file.close()
    expect(read(path)).toBe(
      "2026-11-10T07:00:00.000Z LOG   [App] Starting Gora...\n2026-11-10T07:00:00.000Z ERROR [App] Uncaught exception: boom\n",
    )
    expect(statSync(path).mode & 0o777).toBe(0o600)
    // A second run appends.
    const again = createLogFile({ path, now: at("2026-11-10T08:00:00.000Z") })
    again.write("WARN", "next run")
    again.close()
    expect(read(path).split("\n").filter(Boolean)).toHaveLength(3)
  })

  it("rotates by size and keeps three files", () => {
    const path = join(dir, "main.log")
    const file = createLogFile({ path, maxBytes: 400, files: 3 })
    for (let entry = 0; entry < 40; entry += 1) file.write("LOG", `entry ${String(entry).padStart(2, "0")} ${"x".repeat(60)}`)
    file.close()
    expect(readdirSync(dir).sort()).toEqual(["main.log", "main.log.1", "main.log.2"])
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(400)
    // Newest in main.log, older ones behind it, nothing reordered.
    expect(read(path)).toContain("entry 39")
    const kept = ["main.log.2", "main.log.1", "main.log"].flatMap((name) => [...read(join(dir, name)).matchAll(/entry (\d+)/g)].map((match) => Number(match[1])))
    expect(kept).toEqual([...kept].sort((a, b) => a - b))
    expect(kept[kept.length - 1]).toBe(39)
  })

  it("never throws when the file cannot be written", () => {
    const file = createLogFile({ path: join(dir, "main.log", "not-a-folder", "main.log") })
    createLogFile({ path: join(dir, "main.log") }).write("LOG", "occupies the path as a file")
    expect(() => { for (let i = 0; i < 5; i += 1) file.write("LOG", "lost") }).not.toThrow()
  })
})

describe("what is never written", () => {
  const openRouter = `sk-or-v1-${"0123456789abcdef".repeat(4)}`
  const jwt = `eyJ${"aB3dE6gH9".repeat(3)}.eyJ${"aB3dE6gH9".repeat(6)}.${"aB3dE6gH9".repeat(5)}`

  it.each([
    [`request failed with key ${openRouter}`, "request failed with key [OpenRouter key]"],
    [`authorization: Bearer ${jwt}`, "authorization: [redacted] [JWT key]"],
    ["headers { authorization: 'Bearer abcdefghijklmnop' }", "headers { authorization: '[redacted] [redacted]' }"],
    ["[DeepLink] Received: gora-agents://mcp-oauth?code=4f9a1c2b7d&state=zz91kq", "[DeepLink] Received: gora-agents://mcp-oauth?[redacted]"],
    ["GET http://127.0.0.1:50123/assets/abc?sig=0a1b2c3d4e5f failed", "GET http://127.0.0.1:50123/assets/abc?[redacted] failed"],
    ['body {"token":"dev-token-0123456789","deviceId":"dev-1"}', 'body {"token":"[redacted]","deviceId":"dev-1"}'],
    ["GORA_ENROLL_KEY password=hunter2hunter2 next", "GORA_ENROLL_KEY password=[redacted] next"],
  ])("redacts %s", (line, expected) => {
    expect(redactLogText(line)).toBe(expected)
  })

  it.each([
    "[server-connection] ssh tunnel to gora.example up on 127.0.0.1:50123",
    "[diag] server connection: offline, tunnel reconnecting (attempt 2, in 2 s) — SSH tunnel down (ssh exited (255))",
    "Error: connect ECONNREFUSED 127.0.0.1:4820\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1555:16) { code: 'ECONNREFUSED', state: 'offline' }",
    "[gora-drive] attempt 3 failed (mount_webdav failed); retry in 20s",
    "tokens: 150000 input, 2000 output",
  ])("keeps diagnostics readable: %s", (line) => {
    expect(redactLogText(line)).toBe(line)
  })

  it("redacts and cuts every entry on its way into the file", () => {
    const path = join(dir, "main.log")
    const file = createLogFile({ path })
    file.write("LOG", `pasted ${openRouter}`)
    file.write("LOG", "y".repeat(MAX_ENTRY_CHARS * 3))
    file.close()
    const text = read(path)
    expect(text).not.toContain(openRouter)
    expect(text).toContain("pasted [OpenRouter key]")
    expect(text.split("\n")[1]!.length).toBeLessThan(MAX_ENTRY_CHARS + 100)
    expect(text).toContain(`[+${MAX_ENTRY_CHARS * 2} chars]`)
  })
})

describe("console tee", () => {
  it("copies log, warn and error with stacks, still calls the console, and can be undone", () => {
    const path = join(dir, "main.log")
    const file = createLogFile({ path })
    const calls: unknown[][] = []
    const fake = { log: (...args: unknown[]) => { calls.push(args) }, info: (...args: unknown[]) => { calls.push(args) }, warn: (...args: unknown[]) => { calls.push(args) }, error: (...args: unknown[]) => { calls.push(args) } }
    const originalLog = fake.log
    const undo = teeConsole(file, fake)

    fake.log("[App] Starting Gora%s...", " (DEV)")
    fake.warn("[Protocol] verification failed", { attempt: 2 })
    fake.error("[App] Uncaught exception:", new TypeError("boom in main"))
    fake.error("[App] Unhandled rejection:", Object.assign(new Error("rejected"), { code: "E_REJECTED" }))
    expect(calls).toHaveLength(4)

    const text = read(path)
    expect(text).toMatch(/ LOG {3}\[App\] Starting Gora \(DEV\)\.\.\.\n/)
    expect(text).toMatch(/ WARN {2}\[Protocol\] verification failed \{ attempt: 2 \}\n/)
    expect(text).toMatch(/ ERROR \[App\] Uncaught exception: TypeError: boom in main\n\s+at /)
    expect(text).toMatch(/ ERROR \[App\] Unhandled rejection: Error: rejected\n\s+at /)
    expect(text).toContain("E_REJECTED")

    undo()
    expect(fake.log).toBe(originalLog)
    fake.log("after undo")
    file.close()
    expect(read(path)).not.toContain("after undo")
  })

  it("does not break the caller when the file is unusable", () => {
    const broken: LogFile = { path: "x", write() { throw new Error("disk full") }, close() {} }
    const seen: unknown[] = []
    const fake = { log: (value: unknown) => { seen.push(value) }, info() {}, warn() {}, error() {} }
    teeConsole(broken, fake)
    expect(() => fake.log("still printed")).not.toThrow()
    expect(seen).toEqual(["still printed"])
  })
})

describe("renderer and child-process events", () => {
  class FakeContents extends EventEmitter {
    constructor(readonly id: number, private readonly type = "window") { super() }
    getType() { return this.type }
  }
  function memoryLog() {
    const lines: string[] = []
    const file: LogFile = { path: "memory", write: (level, text) => { lines.push(`${level} ${redactLogText(text)}`) }, close() {} }
    return { lines, file }
  }

  it("logs how long a window was unresponsive", () => {
    const { lines, file } = memoryLog()
    let clock = 1_000_000
    const contents = new FakeContents(1)
    watchWebContents(contents, file, () => clock)
    contents.emit("responsive") // without a preceding hang: nothing
    contents.emit("unresponsive")
    contents.emit("unresponsive") // Electron repeats it while the hang lasts
    clock += 12_340
    contents.emit("responsive")
    expect(lines).toEqual([
      "WARN [diag] window #1: unresponsive",
      "WARN [diag] window #1: responsive again after 12.3 s",
    ])
  })

  it("logs a dead renderer, a failed load without its query string, and skips aborted navigations", () => {
    const { lines, file } = memoryLog()
    const contents = new FakeContents(7)
    watchWebContents(contents, file)
    contents.emit("render-process-gone", {}, { reason: "oom", exitCode: 9 })
    contents.emit("did-fail-load", {}, -3, "ERR_ABORTED", "http://localhost:5173/", true)
    contents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://127.0.0.1:50123/preview/3000/?token=abcdef123456#frag", false)
    expect(lines).toEqual([
      "ERROR [diag] window #7: renderer process gone (reason oom, exit code 9)",
      "ERROR [diag] window #7: load failed (-102 ERR_CONNECTION_REFUSED) sub frame http://127.0.0.1:50123/preview/3000/",
    ])
  })

  it("keeps renderer warnings and errors, short and redacted; ignores info and other people's pages", () => {
    const { lines, file } = memoryLog()
    const contents = new FakeContents(2)
    watchWebContents(contents, file)
    contents.emit("console-message", { level: "info", message: "rendered", lineNumber: 1, sourceId: "file:///app/out/renderer/index.js" })
    contents.emit("console-message", { level: "debug", message: "tick" })
    contents.emit("console-message", { level: "warning", message: "[handleDrop] upload failed", lineNumber: 431, sourceId: "file:///Applications/Gora.app/Contents/Resources/app.asar/out/renderer/assets/index-abc.js?v=1" })
    contents.emit("console-message", { level: "error", message: `Bearer abcdefghijklmnop ${"z".repeat(5_000)}`, lineNumber: 9, sourceId: "" })
    // Electron before 35: positional arguments.
    contents.emit("console-message", {}, 3, "legacy error", 12, "file:///app/legacy.js")
    contents.emit("console-message", {}, 1, "legacy info", 12, "file:///app/legacy.js")
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe("WARN [renderer #2] [handleDrop] upload failed (index-abc.js:431)")
    expect(lines[1]!.startsWith("ERROR [renderer #2] Bearer [redacted] zzz")).toBe(true)
    expect(lines[1]!.length).toBeLessThan(800)
    expect(lines[2]).toBe("ERROR [renderer #2] legacy error (legacy.js:12)")

    const preview = new FakeContents(3, "webview")
    watchWebContents(preview, file)
    preview.emit("console-message", { level: "error", message: "someone else's site" })
    preview.emit("render-process-gone", {}, { reason: "crashed", exitCode: 5 })
    expect(lines.slice(3)).toEqual(["ERROR [diag] webview #3: renderer process gone (reason crashed, exit code 5)"])
  })

  it("watches every web contents the app creates and child processes that die", () => {
    const { lines, file } = memoryLog()
    const app = new EventEmitter()
    watchApp(app, file)
    const contents = new FakeContents(4)
    app.emit("web-contents-created", {}, contents)
    contents.emit("render-process-gone", {}, { reason: "killed", exitCode: 15 })
    app.emit("child-process-gone", {}, { type: "GPU", reason: "crashed", exitCode: 139 })
    app.emit("child-process-gone", {}, { type: "Utility", reason: "oom", exitCode: 9, name: "Network Service" })
    expect(lines).toEqual([
      "ERROR [diag] window #4: renderer process gone (reason killed, exit code 15)",
      "ERROR [diag] child process gone: GPU, reason crashed, exit code 139",
      "ERROR [diag] child process gone: Utility (Network Service), reason oom, exit code 9",
    ])
  })
})

describe("server connection line", () => {
  const base = { kind: "server", status: "connected", lastError: null }
  it("describes each tunnel state without the token or the URL", () => {
    expect(connectionLine({ ...base, tunnel: { status: "up", pid: 812 } })).toBe("[diag] server connection: connected, tunnel up (ssh pid 812)")
    expect(connectionLine({ ...base, status: "offline", lastError: "SSH tunnel down (ssh exited (255))", tunnel: { status: "reconnecting", attempt: 3, delayMs: 4_000 } }))
      .toBe("[diag] server connection: offline, tunnel reconnecting (attempt 3, in 4 s) — SSH tunnel down (ssh exited (255))")
    expect(connectionLine({ ...base, status: "connecting", tunnel: { status: "starting", attempt: 1 } })).toBe("[diag] server connection: connecting, tunnel starting (attempt 1)")
    expect(connectionLine({ ...base, status: "offline", lastError: "Host key not trusted", tunnel: { status: "failed", reason: "host-key-not-trusted" } }))
      .toBe("[diag] server connection: offline, tunnel failed (host-key-not-trusted) — Host key not trusted")
    expect(connectionLine({ ...base, tunnel: null })).toBe("[diag] server connection: connected, no tunnel")
  })
  it("is stable for a state that did not change (the entry point logs transitions only)", () => {
    const status = { ...base, tunnel: { status: "up", pid: 812, since: 1, localPort: 50123 } }
    expect(connectionLine(status)).toBe(connectionLine({ ...status, since: 2 } as typeof status))
  })
})
