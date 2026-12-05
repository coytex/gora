import { EventEmitter } from "node:events"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "@babel/parser"
import { transformSync } from "esbuild"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const directory = dirname(fileURLToPath(import.meta.url))
const indexPath = resolve(directory, "../../index.ts")
const helperPath = resolve(directory, "../first-window-protected-startup.ts")

// Run the real index.ts integration statements, without importing its native
// profile/database bootstrap. Only secret/native service boundaries are faked.
function startupStatements(): string {
  const source = readFileSync(indexPath, "utf8")
  const ast = parse(source, { sourceType: "module", plugins: ["typescript"] })
  let statements: any[] | undefined
  const visit = (node: any) => {
    if (!node || typeof node !== "object" || statements) return
    if (node.type === "BlockStatement" && node.body.some((item: any) => item.type === "VariableDeclaration" && item.declarations.some((value: any) => value.id.name === "mainWindow"))) statements = node.body
    if (!statements) for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit)
      else if (value && typeof value === "object") visit(value)
    }
  }
  visit(ast.program)
  if (!statements) throw new Error("Actual main-window startup block not found")
  const begin = statements.findIndex(item => item.type === "VariableDeclaration" && item.declarations.some((value: any) => value.id.name === "mainWindow"))
  const end = statements.findIndex((item, index) => index > begin && item.type === "IfStatement" && item.test.type === "BinaryExpression" && item.test.left.object?.name === "startupMode" && item.test.right.value === "local")
  if (end < 0) throw new Error("Actual core startup continuation not found")
  return source.slice(statements[begin].start, statements[end].start)
}

function quitPreparationStatements(): string {
  const source = readFileSync(indexPath, "utf8"), ast = parse(source, { sourceType: "module", plugins: ["typescript"] })
  let statements: any[] | undefined
  const visit = (node: any) => {
    if (!node || typeof node !== "object" || statements) return
    if (node.type === "BlockStatement" && node.body.some((item: any) => item.type === "TryStatement" && item.block.body.some((value: any) => value.expression?.type === "AwaitExpression" && value.expression.argument.callee?.name === "prepareDocumentWindows"))) statements = node.body
    if (!statements) for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit)
      else if (value && typeof value === "object") visit(value)
    }
  }
  visit(ast.program)
  if (!statements) throw new Error("Actual quit document-preparation block not found")
  const begin = statements.findIndex(item => item.type === "TryStatement")
  const end = statements.findIndex(item => item.type === "VariableDeclaration" && item.declarations.some((value: any) => value.id.name === "step"))
  return source.slice(statements[begin].start, statements[end].start)
}

async function prepareQuit(controller: AbortController, prepare: () => Promise<void>) {
  const body = transformSync(`return (async () => { let quitCleanupStarted = true; ${quitPreparationStatements()} })()`, { loader: "ts", target: "es2022" }).code
  return new Function("protectedStartupAbort", "prepareDocumentWindows", "BrowserWindow", "setIsQuitting", "console", "dialog", "tm", "getUpdater", body)(controller, prepare, { getAllWindows: () => [] }, () => {}, { error() {}, log() {} }, { async showMessageBox() {} }, (key: string) => key, () => null)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}

class Window extends EventEmitter {
  webContents = new EventEmitter()
  destroyed = false
  isDestroyed() { return this.destroyed }
  close() { this.destroyed = true; this.emit("closed") }
}

async function start(window: Window, executor?: () => Promise<unknown>, mode = "server", cloud?: () => Promise<unknown>, finderStart?: () => Promise<unknown>) {
  const trace: string[] = [], reports: unknown[][] = [], disposed: string[] = [], cancellation = new AbortController()
  // The old production statements have no helper reference; this keeps RED a
  // behavioral ordering failure instead of a missing-module/compile error.
  const helper = existsSync(helperPath) ? await import(helperPath) : {}
  const names = ["createMainWindow", "startupWindows", "process", "startupMode", "electronRuntime", "serverConnection", "join", "initializeMacExecutor", "setLocalExecutorStatus", "shutdownMacExecutor", "initializeDesktopCloud", "initializeGoraDrive", "setGoraDrive", "setCloudSignedInProvider", "applyLoginItem", "powerMonitor", "startProtectedServicesAfterFirstPaint", "console", "protectedStartupAbort", "startupStep", "startupStepSync", "startupMark"]
  const values = [
    () => window, { markReady() {} }, { platform: "darwin" }, { kind: mode },
    { host: { paths: { data: "/synthetic/data", userData: "/synthetic/profile", home: "/synthetic/home" } }, lifecycle: { onShutdown() {} } },
    { getMacExecutorConnection: () => null, onChange: () => () => {} }, join,
    async () => { trace.push("executor"); if (executor) return executor(); return { getState() {}, async reconnect() {} } },
    () => {}, async () => { disposed.push("executor") }, async () => { trace.push("cloud"); return cloud ? cloud() : null },
    () => ({ service: { autoMount: () => false }, async wake() {}, async dispose() { disposed.push("finder") }, async start() { trace.push("finder"); await finderStart?.() } }),
    () => {}, () => {}, () => {}, { on() {}, off() {} }, helper.startProtectedServicesAfterFirstPaint,
    { error: (...args: unknown[]) => reports.push(args), warn: (...args: unknown[]) => reports.push(args) }, cancellation,
    // Timing wrappers (lib/perf/startup-steps.ts) only run the step they time.
    (_name: string, run: () => unknown) => run(), (_name: string, run: () => unknown) => run(), () => {},
  ]
  const body = transformSync(`return (async () => { let disposeDesktopCloud, disposeGoraDrive; ${startupStatements()} })()`, { loader: "ts", target: "es2022" }).code
  let returned = false
  const completion = new Function(...names, body)(...values).then(() => { returned = true }, () => {})
  await Promise.resolve(); await Promise.resolve()
  return { trace, reports, completion, disposed, cancellation, returned: () => returned }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

describe("protected services after the actual primary-window startup", () => {
  // Regression mutation: restoring immediate initializeMacExecutor in index.ts
  // starts a potentially synchronous secret prompt before load/first paint.
  it.each(["load-first", "paint-first"])("does not start protected services until both signals (%s)", async order => {
    const window = new Window(), run = await start(window)
    expect(run.trace).toEqual([])
    expect(run.returned()).toBe(true)
    if (order === "load-first") window.webContents.emit("did-finish-load")
    else window.emit("ready-to-show")
    await vi.advanceTimersByTimeAsync(0)
    expect(run.trace).toEqual([])
    if (order === "load-first") window.emit("ready-to-show")
    else window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(0)
    expect(run.trace).toEqual(["executor", "finder", "cloud"])
    window.emit("ready-to-show"); window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(0)
    expect(run.trace).toEqual(["executor", "finder", "cloud"])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("skips protected work after a main-frame load failure", async () => {
    const window = new Window(), run = await start(window)
    window.webContents.emit("did-fail-load", {}, -2, "synthetic load failure", "file:///synthetic", true)
    window.emit("ready-to-show")
    await vi.advanceTimersByTimeAsync(20000)
    expect(run.trace).toEqual([])
    expect(run.reports.flat()).toContain("load-failed")
    expect(window.webContents.listenerCount("did-finish-load")).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("does not treat a subframe failure as failure of the primary navigation", async () => {
    const window = new Window(), run = await start(window)
    window.webContents.emit("did-fail-load", {}, -2, "synthetic subframe", "about:blank", false)
    expect(run.trace).toEqual([])
    window.emit("ready-to-show"); window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(0)
    expect(run.trace).toEqual(["executor", "finder", "cloud"])
  })

  it("skips startup if the window closes while navigation is pending", async () => {
    const window = new Window(), run = await start(window)
    window.close()
    await vi.advanceTimersByTimeAsync(20000)
    expect(run.trace).toEqual([])
    expect(run.reports.flat()).toContain("window-closed")
    expect(window.listenerCount("ready-to-show")).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("times out a renderer that never reaches readiness without starting protected work", async () => {
    const window = new Window(), run = await start(window)
    window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(20000)
    expect(run.trace).toEqual([])
    expect(run.reports.flat()).toContain("timeout")
    expect(vi.getTimerCount()).toBe(0)
  })

  it("keeps core startup independent of an optional initializer failure without exposing its message", async () => {
    const window = new Window(), run = await start(window, async () => { throw new Error("synthetic-secret-sentinel") })
    expect(run.returned()).toBe(true)
    window.webContents.emit("did-finish-load"); window.emit("ready-to-show")
    await vi.advanceTimersByTimeAsync(0)
    expect(run.trace).toEqual(["executor"])
    expect(run.reports.flat()).toContain("initialization-failed")
    expect(JSON.stringify(run.reports)).not.toContain("synthetic-secret-sentinel")
    expect(vi.getTimerCount()).toBe(0)
  })

  it("cancels protected startup only after actual quit document preparation succeeds", async () => {
    const window = new Window(), run = await start(window), documentSave = deferred<void>()
    const quitting = prepareQuit(run.cancellation, () => documentSave.promise)
    expect(run.cancellation.signal.aborted).toBe(false)
    documentSave.resolve(); await quitting
    expect(run.cancellation.signal.aborted).toBe(true)
    window.emit("ready-to-show"); window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(20000)
    expect(run.trace).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("does not cancel optional services if document preparation cancels quit", async () => {
    const window = new Window(), run = await start(window)
    await prepareQuit(run.cancellation, async () => { throw new Error("synthetic save failed") })
    expect(run.cancellation.signal.aborted).toBe(false)
    window.emit("ready-to-show"); window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(0)
    expect(run.trace).toEqual(["executor", "finder", "cloud"])
  })

  it.each(["executor", "cloud"])("disposes late %s initialization after quit and starts no later service", async phase => {
    const window = new Window(), pending = deferred<any>(), cloudDisposed: string[] = []
    const run = await start(window, phase === "executor" ? () => pending.promise : undefined, "server", phase === "cloud" ? () => pending.promise : undefined)
    window.emit("ready-to-show"); window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(0)
    await prepareQuit(run.cancellation, async () => {})
    pending.resolve(phase === "executor" ? { getState() {}, async reconnect() {} } : { async dispose() { cloudDisposed.push("cloud") } })
    await vi.advanceTimersByTimeAsync(0)
    expect(phase === "cloud" ? cloudDisposed : run.disposed).toContain(phase)
    expect(run.trace).toEqual(phase === "executor" ? ["executor"] : ["executor", "finder", "cloud"])
  })

  it("disposes late executor initialization if the primary window closes", async () => {
    const window = new Window(), pending = deferred<any>(), run = await start(window, () => pending.promise)
    window.emit("ready-to-show"); window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(0)
    window.close(); pending.resolve({ getState() {}, async reconnect() {} })
    await vi.advanceTimersByTimeAsync(0)
    expect(run.disposed).toEqual(["executor"])
    expect(run.trace).toEqual(["executor"])
  })

  it("uses a finite class when an initializer provides a secret-bearing custom error name", async () => {
    const problem = new Error("synthetic-message"), window = new Window()
    problem.name = "synthetic-name-sentinel"
    const run = await start(window, async () => { throw problem })
    window.emit("ready-to-show"); window.webContents.emit("did-finish-load")
    await vi.advanceTimersByTimeAsync(0)
    expect(run.reports.flat()).toContain("Other")
    expect(JSON.stringify(run.reports)).not.toContain("synthetic-name-sentinel")
  })

  it("cleans up using the captured WebContents when the destroyed BrowserWindow no longer exposes it", async () => {
    const window = new Window(), contents = window.webContents
    Object.defineProperty(window, "webContents", { get() { if (window.destroyed) throw new Error("destroyed native window"); return contents } })
    const run = await start(window)
    expect(() => window.close()).not.toThrow()
    await vi.advanceTimersByTimeAsync(20000)
    expect(run.trace).toEqual([])
    expect(contents.listenerCount("did-finish-load")).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("executor window API exists before the first window loads", () => {
  // «No handler registered for 'executor:get-state'»: the renderer asks as soon as it loads, the
  // executor itself starts only after the first paint. The handlers must be registered first.
  it("index.ts installs the executor IPC gate before it creates the main window", () => {
    const source = readFileSync(indexPath, "utf8")
    const gate = source.indexOf("installExecutorIpcGate({"), window = source.indexOf("const mainWindow =")
    expect(gate).toBeGreaterThan(0)
    expect(window).toBeGreaterThan(gate)
    expect(source.indexOf("initializeMacExecutor(")).toBeGreaterThan(window)
  })
})
