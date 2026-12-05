import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { BlenderAbortError, BlenderProcess, BlenderTimeoutError, ProcessPool } from "../process"
import { fakeRuntime } from "./helpers"

const live: BlenderProcess[] = []
const make = (overrides = {}) => {
  const runtime = fakeRuntime(overrides)
  const process = new BlenderProcess(runtime, join(runtime.blenderDir, "scene.blend"))
  live.push(process)
  return { runtime, process }
}
afterEach(async () => { await Promise.all(live.splice(0).map((p) => p.shutdown())) })

describe("BlenderProcess", () => {
  it("starts once, keeps the process between calls and returns replies in order", async () => {
    const { process } = make()
    const [a, b, c] = await Promise.all([1, 2, 3].map((n) => process.call("echo", { n }, { timeoutMs: 5000 })))
    expect([a, b, c].map((reply) => reply.data.params.n)).toEqual([1, 2, 3])
    expect(new Set([a, b, c].map((reply) => reply.data.pid)).size).toBe(1)
    expect(process.starts).toBe(1)
  })

  it("ignores non-protocol output lines from Blender", async () => {
    const { process } = make()
    const reply = await process.call("echo", {}, { timeoutMs: 5000 })
    expect(reply.ok).toBe(true)
    expect(process.recentOutput()).toContain("noise line from blender")
  })

  it("passes the scene, the libraries and the user folder to Blender, with the scene file as an argument once it exists", async () => {
    const runtime = fakeRuntime({ libDir: "/opt/extra-libs" })
    const logFile = join(runtime.bridgeDir, "..", "launch.log")
    mkdirSync(runtime.blenderDir, { recursive: true })
    writeFileSync(join(runtime.blenderDir, ".fake.json"), JSON.stringify({ log: logFile }))
    const blender = new BlenderProcess(runtime, join(runtime.blenderDir, "scene.blend"))
    live.push(blender)
    await blender.call("echo", {}, { timeoutMs: 5000 })
    await blender.shutdown()
    await blender.call("echo", {}, { timeoutMs: 5000 })
    const launches = readFileSync(logFile, "utf8").split("\n").filter(Boolean)
    expect(launches).toHaveLength(2)
    expect(launches[0]).toContain("-b --factory-startup -noaudio --threads 2")
    expect(launches[0]).not.toContain("scene.blend")
    expect(launches[1]).toContain("scene.blend")
    expect(launches[0]).toContain("lib=/opt/extra-libs")
    expect(launches[0]).toContain(`user=${runtime.userDir}`)
  })

  it("kills Blender on a timeout, rejects the call, and the next call starts a fresh process", async () => {
    const { process } = make()
    await process.call("echo", {}, { timeoutMs: 5000 })
    const before = process.pid
    await expect(process.call("exec", { code: "sleep:5000" }, { timeoutMs: 300 })).rejects.toBeInstanceOf(BlenderTimeoutError)
    expect(process.running).toBe(false)
    const after = await process.call("echo", {}, { timeoutMs: 5000 })
    expect(after.ok).toBe(true)
    expect(process.pid).not.toBe(before)
    expect(process.starts).toBe(2)
  })

  it("cancels a running call on abort and kills Blender", async () => {
    const { process } = make()
    await process.call("echo", {}, { timeoutMs: 5000 })
    const controller = new AbortController()
    const pending = process.call("exec", { code: "sleep:5000" }, { timeoutMs: 10_000, signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    await expect(pending).rejects.toBeInstanceOf(BlenderAbortError)
    expect(process.running).toBe(false)
  })

  it("does not start a call that was already aborted", async () => {
    const { process } = make()
    const controller = new AbortController()
    controller.abort()
    await expect(process.call("echo", {}, { timeoutMs: 5000, signal: controller.signal })).rejects.toBeInstanceOf(BlenderAbortError)
    expect(process.starts).toBe(0)
  })

  it("reports a crash with Blender's last output and recovers on the next call", async () => {
    const { process } = make()
    await expect(process.call("crash", {}, { timeoutMs: 5000 })).rejects.toThrow(/Blender exited \(3\)/)
    expect((await process.call("echo", {}, { timeoutMs: 5000 })).ok).toBe(true)
  })

  it("gives up when Blender never says it is ready", async () => {
    const runtime = fakeRuntime({ startTimeoutMs: 400 })
    mkdirSync(runtime.blenderDir, { recursive: true })
    writeFileSync(join(runtime.blenderDir, ".fake.json"), JSON.stringify({ neverReady: true }))
    const blender = new BlenderProcess(runtime, join(runtime.blenderDir, "scene.blend"))
    live.push(blender)
    await expect(blender.call("echo", {}, { timeoutMs: 5000 })).rejects.toThrow(/did not start/)
    expect(blender.running).toBe(false)
  })

  it("shuts the process down after the idle period", async () => {
    const { process } = make({ idleMs: 300 })
    await process.call("echo", {}, { timeoutMs: 5000 })
    expect(process.running).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(process.running).toBe(false)
  })

  it("writes the bridge script under a content-hash name", async () => {
    const { runtime, process } = make()
    await process.call("echo", {}, { timeoutMs: 5000 })
    const { readdirSync } = await import("node:fs")
    const files = readdirSync(runtime.bridgeDir)
    expect(files.some((name) => /^bridge-[0-9a-f]{12}\.py$/.test(name))).toBe(true)
    expect(existsSync(join(runtime.bridgeDir, files[0]!))).toBe(true)
  })
})

describe("ProcessPool", () => {
  it("keeps at most `max` live processes and stops the least recently used", async () => {
    const runtime = fakeRuntime()
    const pool = new ProcessPool(runtime, 2)
    const a = pool.get(join(runtime.blenderDir, "a.blend"))
    const b = pool.get(join(runtime.blenderDir, "b.blend"))
    await a.call("echo", {}, { timeoutMs: 5000 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await b.call("echo", {}, { timeoutMs: 5000 })
    const c = pool.get(join(runtime.blenderDir, "c.blend"))
    await c.call("echo", {}, { timeoutMs: 5000 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(pool.list().filter((item) => item.running).length).toBeLessThanOrEqual(2)
    expect(a.running).toBe(false)
    expect(pool.get(join(runtime.blenderDir, "a.blend"))).toBe(a)
    await pool.closeAll()
  })
})
