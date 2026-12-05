import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PREVIEW_RUNNER_IDLE_MINUTES, PREVIEW_RUNNER_MAX_PER_PROJECT, PREVIEW_RUNNER_PROXY_TTL_MS, PREVIEW_RUNNER_VIEWER_TTL_MS, type PreviewRunnerPhase } from "../../../../shared/preview-runner"
import { PreviewCapError, PreviewRunner, type PreviewRunnerDeps } from "../runner"

vi.setConfig({ testTimeout: 40_000 })

const MIN = 60_000
const SERVER_JS = `require("http").createServer((q, r) => r.end("ok")).listen(Number(process.env.PORT), "127.0.0.1")`
const runners: PreviewRunner[] = []
const folders = new Map<string, string>()

/** Keys of one project "P" (chat copies), each in a folder of its own; "other" belongs to another project. */
function folderFor(key: string): string {
  let folder = folders.get(key)
  if (!folder) {
    folder = realpathSync(mkdtempSync(join(tmpdir(), "gora-preview-limits-")))
    mkdirSync(join(folder, ".gora"), { recursive: true })
    writeFileSync(join(folder, "server.js"), SERVER_JS)
    writeFileSync(join(folder, ".gora/preview.json"), JSON.stringify({ version: 1, label: "t", command: ["node", "server.js"], env: ["PORT", "HOST"] }))
    folders.set(key, folder)
  }
  return folder
}

function makeRunner(over: Partial<PreviewRunnerDeps> & { clock?: { now: number } } = {}): { runner: PreviewRunner; clock: { now: number } } {
  const clock = over.clock ?? { now: 1_000_000 }
  const runner = new PreviewRunner({
    resolveProject: (key) => ({ path: folderFor(key), name: `Name of ${key}` }),
    projectOf: (key) => (key === "other" ? "Q" : "P"),
    baseEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin" }),
    readyTimeoutMs: 15_000,
    stopGraceMs: 1500,
    now: () => clock.now,
    ...over,
  })
  runners.push(runner)
  return { runner, clock }
}

async function running(runner: PreviewRunner, key: string): Promise<void> {
  const deadline = Date.now() + 20_000
  for (;;) {
    const phase: PreviewRunnerPhase = (await runner.status(key)).phase
    if (phase === "running") return
    if (phase === "failed" || Date.now() > deadline) throw new Error(`${key} is ${phase}`)
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
}

async function startAll(runner: PreviewRunner, clock: { now: number }, keys: string[]): Promise<void> {
  for (const key of keys) {
    await runner.start(key)
    await running(runner, key)
    clock.now += 1_000
  }
}

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.dispose()))
  folders.clear()
})

describe("idle policy", () => {
  it("defaults: ten minutes idle, three previews per project", () => {
    expect(PREVIEW_RUNNER_IDLE_MINUTES).toBe(10)
    expect(PREVIEW_RUNNER_MAX_PER_PROJECT).toBe(3)
  })

  it("a preview nobody looks at stops after ten minutes by default, not before", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:a"])
    clock.now += 9 * MIN
    expect(await runner.stopIdle()).toEqual([])
    clock.now += 2 * MIN
    expect(await runner.stopIdle()).toEqual(["chat:a"])
    expect(await runner.status("chat:a")).toMatchObject({ phase: "stopped", stoppedReason: "idle" })
  })

  it("the limit is configurable (settings at each decision, a fixed value for tests)", async () => {
    const limits = { idleMinutes: 2 }
    const { runner, clock } = makeRunner({ limits: () => limits })
    await startAll(runner, clock, ["chat:a"])
    clock.now += 3 * MIN
    expect(await runner.stopIdle()).toEqual(["chat:a"])
    const fixed = makeRunner({ idleMs: 30 * MIN })
    await startAll(fixed.runner, fixed.clock, ["chat:b"])
    fixed.clock.now += 20 * MIN
    expect(await fixed.runner.stopIdle()).toEqual([])
  })

  it("a pane that keeps pinging keeps the preview; once it stops, the ten minutes run from its last ping", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:a"])
    for (let i = 0; i < 6; i += 1) {
      clock.now += 5 * MIN
      await runner.status("chat:a", { viewing: true, viewerId: "pane" })
      expect(await runner.stopIdle()).toEqual([])
    }
    clock.now += 9 * MIN
    expect(await runner.stopIdle()).toEqual([])
    clock.now += 2 * MIN
    expect(await runner.stopIdle()).toEqual(["chat:a"])
  })

  it("a page request through the proxy counts as use", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:a"])
    const port = (await runner.status("chat:a")).port!
    clock.now += 9 * MIN
    runner.touchPort(port)
    clock.now += 9 * MIN
    expect(await runner.stopIdle()).toEqual([])
  })

  it("a status without `viewing` (a list, a probe) does not count as a viewer", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:a"])
    clock.now += 9 * MIN
    await runner.status("chat:a")
    clock.now += 2 * MIN
    expect(await runner.stopIdle()).toEqual(["chat:a"])
  })

  it("never stops a preview with an attached viewer, whatever the clock says", async () => {
    // idle limit shorter than the viewer lifetime: the viewer still wins
    const { runner, clock } = makeRunner({ idleMs: 1_000 })
    await startAll(runner, clock, ["chat:a"])
    await runner.status("chat:a", { viewing: true, viewerId: "pane" })
    clock.now += 30_000
    expect(await runner.stopIdle()).toEqual([])
    clock.now += PREVIEW_RUNNER_VIEWER_TTL_MS
    expect(await runner.stopIdle()).toEqual(["chat:a"])
  })
})

describe("releasing the viewer when the owner moves to another chat", () => {
  it("a released viewer no longer protects the preview from eviction; another pane's does", async () => {
    const { runner, clock } = makeRunner({ limits: () => ({ maxPerProject: 1 }) })
    await startAll(runner, clock, ["chat:a"])
    await runner.status("chat:a", { viewing: true, viewerId: "pane-1" })
    await runner.status("chat:a", { viewing: true, viewerId: "pane-2" })
    runner.releaseViewer("chat:a", "pane-1")
    expect(runner.list()[0]!.viewerActive).toBe(true)
    await expect(runner.start("chat:b")).rejects.toBeInstanceOf(PreviewCapError)
    runner.releaseViewer("chat:a", "pane-2")
    expect(runner.list()[0]!.viewerActive).toBe(false)
    await runner.start("chat:b")
    await running(runner, "chat:b")
    expect((await runner.status("chat:a")).stoppedReason).toBe("evicted")
  })

  it("releasing an unknown preview or viewer is harmless", () => {
    const { runner } = makeRunner()
    expect(() => runner.releaseViewer("chat:none", "x")).not.toThrow()
  })
})

describe("the per-project cap", () => {
  it("a start over the cap evicts the oldest idle preview of that project and only that one", async () => {
    const { runner, clock } = makeRunner({ limits: () => ({ maxPerProject: 3 }) })
    await startAll(runner, clock, ["chat:a", "chat:b", "chat:c", "other"])
    // b was used most recently, a is the oldest
    await runner.status("chat:b", { viewing: true, viewerId: "x" })
    runner.releaseViewer("chat:b", "x")
    clock.now += 1_000
    await runner.start("chat:d")
    await running(runner, "chat:d")
    expect(await runner.status("chat:a")).toMatchObject({ phase: "stopped", stoppedReason: "evicted" })
    expect((await runner.status("chat:b")).phase).toBe("running")
    expect((await runner.status("chat:c")).phase).toBe("running")
    expect((await runner.status("other")).phase).toBe("running")
    expect(runner.list().filter((preview) => preview.projectId === "P")).toHaveLength(3)
  })

  it("never evicts one that is being looked at: the oldest idle one goes even if a viewed one is older", async () => {
    const { runner, clock } = makeRunner({ limits: () => ({ maxPerProject: 2 }) })
    await startAll(runner, clock, ["chat:a", "chat:b"])
    await runner.status("chat:a", { viewing: true, viewerId: "pane" })
    clock.now += 1_000
    await runner.start("chat:c")
    await running(runner, "chat:c")
    expect((await runner.status("chat:a")).phase).toBe("running")
    expect((await runner.status("chat:b")).stoppedReason).toBe("evicted")
  })

  it("refuses with a clear message when every preview of the project is in use, and starts nothing", async () => {
    const { runner, clock } = makeRunner({ limits: () => ({ maxPerProject: 2 }) })
    await startAll(runner, clock, ["chat:a", "chat:b"])
    await runner.status("chat:a", { viewing: true, viewerId: "p1" })
    await runner.status("chat:b", { viewing: true, viewerId: "p2" })
    const error = await runner.start("chat:c").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PreviewCapError)
    expect((error as PreviewCapError).message).toMatch(/already has 2 previews running and all of them are being looked at/)
    expect((await runner.status("chat:c")).phase).toBe("idle")
    expect(runner.list().map((preview) => preview.key).sort()).toEqual(["chat:a", "chat:b"])
    // closing one pane makes room
    runner.releaseViewer("chat:a", "p1")
    await runner.start("chat:c")
    await running(runner, "chat:c")
  })

  it("a page request in the last seconds protects a preview, a minute later it does not", async () => {
    const { runner, clock } = makeRunner({ limits: () => ({ maxPerProject: 1 }) })
    await startAll(runner, clock, ["chat:a"])
    runner.touchPort((await runner.status("chat:a")).port!)
    await expect(runner.start("chat:b")).rejects.toBeInstanceOf(PreviewCapError)
    clock.now += PREVIEW_RUNNER_PROXY_TTL_MS + 1_000
    await runner.start("chat:b")
    await running(runner, "chat:b")
  })

  it("two starts at once never both pass the cap", async () => {
    const { runner, clock } = makeRunner({ limits: () => ({ maxPerProject: 1 }) })
    await startAll(runner, clock, ["chat:a"])
    const results = await Promise.allSettled([runner.start("chat:b"), runner.start("chat:c")])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1)
    const winner = (await runner.status("chat:b")).phase !== "idle" ? "chat:b" : "chat:c"
    await running(runner, winner)
    expect(runner.list()).toHaveLength(1)
  })

  it("starting a preview that already runs, or restarting one, does not need a slot", async () => {
    const { runner, clock } = makeRunner({ limits: () => ({ maxPerProject: 1 }) })
    await startAll(runner, clock, ["chat:a"])
    await runner.status("chat:a", { viewing: true, viewerId: "pane" })
    expect((await runner.start("chat:a")).phase).toBe("running")
    await runner.restart("chat:a")
    await running(runner, "chat:a")
  })

  it("an agent's start (no viewer, no trust prompt) works under the cap and gets the full idle window", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:a", "chat:b", "chat:c"])
    await runner.start("chat:d")
    await running(runner, "chat:d")
    expect(runner.list().filter((preview) => preview.projectId === "P")).toHaveLength(3)
    clock.now += 5 * MIN
    expect(await runner.stopIdle()).toEqual([])
  })
})

describe("evict and list (what the watchdog and the process panel use)", () => {
  it("lists previews with their chat, phase, port and whether someone looks", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:abc", "other"])
    await runner.status("chat:abc", { viewing: true, viewerId: "pane" })
    const list = runner.list()
    const chat = list.find((preview) => preview.key === "chat:abc")!
    expect(chat).toMatchObject({ chatId: "abc", projectId: "P", phase: "running", viewerActive: true })
    expect(chat.port).toBeGreaterThan(0)
    expect(chat.pid).toBeGreaterThan(0)
    expect(list.find((preview) => preview.key === "other")).toMatchObject({ chatId: null, projectId: "Q", viewerActive: false })
  })

  it("evict stops an unwatched preview and leaves a watched one alone", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:a", "chat:b"])
    await runner.status("chat:b", { viewing: true, viewerId: "pane" })
    expect(await runner.evict("chat:b")).toBe(false)
    expect(await runner.evict("chat:a")).toBe(true)
    expect(await runner.evict("chat:a")).toBe(false)
    expect(await runner.evict("chat:none")).toBe(false)
    expect((await runner.status("chat:a")).stoppedReason).toBe("evicted")
    expect((await runner.status("chat:b")).phase).toBe("running")
  })

  it("a viewer that arrives while evict waits for its turn saves the preview", async () => {
    const { runner, clock } = makeRunner()
    await startAll(runner, clock, ["chat:a"])
    const pending = runner.evict("chat:a")
    await runner.status("chat:a", { viewing: true, viewerId: "pane" })
    // the eviction re-checks inside the queue; it may have run before the ping, in which case the preview is gone, never half-stopped
    const evicted = await pending
    const phase = (await runner.status("chat:a")).phase
    expect(phase).toBe(evicted ? "stopped" : "running")
  })
})
