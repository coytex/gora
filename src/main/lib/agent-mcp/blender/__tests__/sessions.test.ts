/**
 * Several sessions on one machine: they share a scene file (a lock keeps every session's change), a render-slot
 * pool, a cap on live Blenders and the tool surface's limits on waiting. The last test runs against a real
 * Blender when GORA_BLENDER_BIN points at one (it is skipped otherwise).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { acquireSceneLock, SceneLockTimeoutError } from "../lock"
import { loadBlenderRuntime } from "../config"
import { BlenderProcess } from "../process"
import { acquireSlot } from "../slots"
import { createBlenderMcpServer, type BlenderServerHandle } from "../tools"
import { fakeRuntime } from "./helpers"

const live: BlenderProcess[] = []
const handles: BlenderServerHandle[] = []
afterEach(async () => {
  await Promise.all(live.splice(0).map((p) => p.shutdown()))
  await Promise.all(handles.splice(0).map((handle) => handle.close()))
})

async function connect(runtime = fakeRuntime()) {
  mkdirSync(runtime.projectDir, { recursive: true })
  const handle = createBlenderMcpServer(runtime)
  handles.push(handle)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1" })
  await Promise.all([handle.server.connect(serverSide), client.connect(clientSide)])
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args })
    const text = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text")?.text ?? ""
    let data: any = null
    try { data = JSON.parse(text) } catch { /* plain text */ }
    return { isError: Boolean(result.isError), text, data }
  }
  return { runtime, call, handle }
}

describe("the scene lock", () => {
  it("lets one session at a time change a scene, and frees it for the next", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "gora-lock-")), "locks")
    const scenePath = "/p/blender/scene.blend"
    const release = await acquireSceneLock({ dir, scenePath, timeoutMs: 100 })
    await expect(acquireSceneLock({ dir, scenePath, timeoutMs: 150, pollMs: 20 })).rejects.toBeInstanceOf(SceneLockTimeoutError)
    const other = await acquireSceneLock({ dir, scenePath: "/p/blender/other.blend", timeoutMs: 100 })
    other()
    setTimeout(release, 100)
    const next = await acquireSceneLock({ dir, scenePath, timeoutMs: 2000, pollMs: 20 })
    next()
  })

  it("takes over a lock whose owner is gone", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "gora-lock-")), "locks")
    const first = await acquireSceneLock({ dir, scenePath: "/p/s.blend", timeoutMs: 100 })
    void first
    const { readdirSync } = await import("node:fs")
    const file = join(dir, readdirSync(dir)[0]!)
    writeFileSync(file, `2147483000 ${Date.now()}`)
    const taken = await acquireSceneLock({ dir, scenePath: "/p/s.blend", timeoutMs: 500 })
    taken()
  })

  it("serialises mutating calls of two MCP processes on one scene, while reads are not held up", async () => {
    const runtime = fakeRuntime()
    const scene = join(runtime.blenderDir, "scene.blend")
    const a = new BlenderProcess(runtime, scene)
    const b = new BlenderProcess(runtime, scene) // another session: its own Blender on the same file
    const c = new BlenderProcess(runtime, scene) // and a third that only looks
    live.push(a, b, c)
    const order: string[] = []
    const first = a.call("exec", { code: "sleep:500" }, { timeoutMs: 5000 }).then(() => order.push("a-done"))
    await new Promise((resolve) => setTimeout(resolve, 150)) // a holds the lock now
    const second = b.call("exec", { code: "sleep:0" }, { timeoutMs: 5000 }).then(() => order.push("b-done"))
    const read = await c.call("info", {}, { timeoutMs: 5000 })
    expect(read.ok).toBe(true)
    expect(order).toEqual([]) // the read answered at once; b's change still waits
    await Promise.all([first, second])
    expect(order).toEqual(["a-done", "b-done"])
  })

  it("stops waiting for a scene another session holds when the call is cancelled", async () => {
    const { runtime, call } = await connect()
    mkdirSync(runtime.blenderDir, { recursive: true })
    const scene = join(runtime.blenderDir, "scene.blend")
    const release = await acquireSceneLock({ dir: runtime.slotsDir, scenePath: scene, timeoutMs: 100 })
    const held = new BlenderProcess({ ...runtime }, scene)
    live.push(held)
    // Shorten nothing: the wait is 30 s in production, so only check the lock file is honoured by a fast cancel.
    const controller = new AbortController()
    const pending = held.call("exec", { code: "x" }, { timeoutMs: 5000, signal: controller.signal })
    setTimeout(() => controller.abort(), 200)
    await expect(pending).rejects.toThrow(/Cancelled while waiting for the scene/)
    release()
    expect((await call("create_primitive", { kind: "cube" })).isError).toBe(false)
  })
})

describe("limits across sessions", () => {
  it("caps the live Blender processes of the whole machine", async () => {
    const runtime = fakeRuntime({ maxLiveProcesses: 1, slotWaitMs: 200 })
    const a = new BlenderProcess(runtime, join(runtime.blenderDir, "a.blend"))
    const b = new BlenderProcess(runtime, join(runtime.blenderDir, "b.blend"))
    live.push(a, b)
    await a.call("echo", {}, { timeoutMs: 5000 })
    await expect(b.call("echo", {}, { timeoutMs: 5000 })).rejects.toThrow(/Blender sessions are busy/)
    await a.shutdown()
    expect((await b.call("echo", {}, { timeoutMs: 5000 })).ok).toBe(true)
  })

  it("render_preview does not hold the turn for minutes when every render slot is busy", async () => {
    const { runtime, call } = await connect(fakeRuntime({ maxConcurrentRenders: 1, slotWaitMs: 300 }))
    expect((await call("create_primitive", { kind: "cube" })).isError).toBe(false)
    const slot = await acquireSlot({ dir: runtime.slotsDir, max: 1, timeoutMs: 100 })
    const started = Date.now()
    const busy = await call("render_preview", {})
    slot.release()
    expect(busy.isError).toBe(true)
    expect(busy.text).toMatch(/render slots are busy/)
    expect(Date.now() - started).toBeLessThan(3000)
  })
})

describe("what the tools leave in the project", () => {
  it("writes a .gitignore for the transient files once, and never over the owner's own", async () => {
    const { runtime, call } = await connect()
    await call("create_primitive", { kind: "cube" })
    const file = join(runtime.blenderDir, ".gitignore")
    expect(readFileSync(file, "utf8")).toMatch(/^jobs\/$/m)
    expect(readFileSync(file, "utf8")).toMatch(/^previews\/$/m)
    expect(readFileSync(file, "utf8")).toMatch(/^core$/m)
    writeFileSync(file, "mine\n")
    await call("create_primitive", { kind: "cube" })
    expect(readFileSync(file, "utf8")).toBe("mine\n")
  })

  it("scene_info on a scene that does not exist reports it without creating anything (it is allowed in plan mode)", async () => {
    const { runtime, call } = await connect()
    const info = await call("scene_info", { scene: "nope" })
    expect(info.isError).toBe(true)
    expect(info.text).toContain("does not exist yet")
    expect(existsSync(join(runtime.blenderDir, "nope.blend"))).toBe(false)
  })

  it("refuses to export through a dangling symlink (it would create the file outside the project)", async () => {
    const { runtime, call } = await connect()
    const outside = mkdtempSync(join(tmpdir(), "gora-outside-"))
    const target = join(outside, "dangling-target.glb")
    symlinkSync(target, join(runtime.projectDir, "dang.glb"))
    await call("create_primitive", { kind: "cube" })
    const result = await call("export_model", { path: join(runtime.projectDir, "dang.glb") })
    expect(result.isError).toBe(true)
    expect(existsSync(target)).toBe(false)
  })
})

const REAL = process.env.GORA_BLENDER_BIN
describe.skipIf(!REAL || !existsSync(REAL))("two sessions on one scene with a real Blender", () => {
  it("keeps the changes of both (no lost update)", async () => {
    const env = { ...process.env, GORA_BLENDER_PROJECT_DIR: mkdtempSync(join(tmpdir(), "gora-real-")) }
    const runtime = loadBlenderRuntime(env as NodeJS.ProcessEnv)
    const a = await connect(runtime)
    const b = await connect(runtime)
    expect((await a.call("create_primitive", { kind: "cube", name: "A1" })).isError).toBe(false)
    expect((await b.call("create_primitive", { kind: "cube", name: "B1" })).isError).toBe(false)
    expect((await a.call("create_primitive", { kind: "cube", name: "A2" })).isError).toBe(false)
    const info = await b.call("scene_info", {})
    const names = (info.data.objects as Array<{ name: string }>).map((object) => object.name).sort()
    expect(names).toEqual(["A1", "A2", "B1"])
  }, 120_000)
})
