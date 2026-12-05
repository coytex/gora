/**
 * render_final jobs beyond the MCP process: a detached runner outlives the session that queued the job (a Claude
 * turn ends and takes its MCP server with it), any later MCP process reads the true status, and a runner that is
 * gone is reported as failed. Plus the shell wrappers around Blender: core dumps off, time cap, no orphan.
 */
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { JobManager, normaliseFinalSpec } from "../jobs"
import { blenderCommand, jobCommand, pidAlive, sweepTemp, tempDirFor, blenderEnv } from "../process"
import { fakeRuntime } from "./helpers"

const FAKE_RUNNER = join(import.meta.dirname, "fake-runner.cjs")
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until<T>(read: () => T | null | undefined | false, ms = 25_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = read()
    if (value) return value
    if (Date.now() > end) throw new Error("timed out waiting")
    await sleep(40)
  }
}
const cleanup: Array<() => void> = []
afterEach(() => { for (const fn of cleanup.splice(0)) try { fn() } catch { /* gone */ } })

function sceneIn(runtime: ReturnType<typeof fakeRuntime>) {
  mkdirSync(runtime.blenderDir, { recursive: true })
  const scene = join(runtime.blenderDir, "scene.blend")
  writeFileSync(scene, "BLENDER-FAKE")
  return scene
}

// The runners are real node processes: starting one is slow while the whole suite runs.
describe("a detached runner", { timeout: 40_000 }, () => {
  it("keeps the job alive when the MCP process that started it is closed, and another MCP process sees it finish", async () => {
    const runtime = fakeRuntime()
    const scene = sceneIn(runtime)
    writeFileSync(join(runtime.blenderDir, ".fake.json"), JSON.stringify({ runnerMs: 700 }))
    const first = new JobManager(runtime, { command: process.execPath, args: [FAKE_RUNNER] })
    const started = first.start("scene", scene, normaliseFinalSpec({}))
    const runnerPid = started.runnerPid!
    cleanup.push(() => process.kill(runnerPid, "SIGKILL"))
    first.killAll() // the session ends: a detached job is not stopped
    const second = new JobManager(runtime) // a later MCP process
    const running = await until(() => { const r = second.read(started.id); return r?.status === "running" ? r : null })
    expect(running.runnerPid).toBe(runnerPid)
    expect(pidAlive(runnerPid)).toBe(true)
    const done = await until(() => { const r = second.read(started.id); return r?.status === "done" ? r : null })
    expect(done.files).toHaveLength(1)
    expect(existsSync(done.files[0]!)).toBe(true)
  })

  it("reports a job as failed once its runner is gone, instead of running forever", async () => {
    const runtime = fakeRuntime()
    const scene = sceneIn(runtime)
    writeFileSync(join(runtime.blenderDir, ".fake.json"), JSON.stringify({ runnerMs: 60_000 }))
    const manager = new JobManager(runtime, { command: process.execPath, args: [FAKE_RUNNER] })
    const started = manager.start("scene", scene, normaliseFinalSpec({}))
    cleanup.push(() => { try { process.kill(started.runnerPid!, "SIGKILL") } catch { /* gone */ } })
    await until(() => manager.read(started.id)?.status === "running")
    process.kill(started.runnerPid!, "SIGKILL")
    const failed = await until(() => { const r = manager.read(started.id); return r?.status === "failed" ? r : null })
    expect(failed.error).toMatch(/stopped before it finished/)
  })

  it("does not call a fresh job failed before its runner has reported", () => {
    const runtime = fakeRuntime()
    sceneIn(runtime)
    mkdirSync(join(runtime.blenderDir, "jobs"), { recursive: true })
    const id = "abc123-xyz9"
    const record = { id, scene: "scene", status: "queued", createdAt: Date.now(), spec: normaliseFinalSpec({}), outDir: join(runtime.blenderDir, "renders", id), files: [], progress: 0, frames: 1 }
    writeFileSync(join(runtime.blenderDir, "jobs", `${id}.json`), JSON.stringify(record))
    const manager = new JobManager(runtime)
    expect(manager.read(id)?.status).toBe("queued")
    writeFileSync(join(runtime.blenderDir, "jobs", `${id}.json`), JSON.stringify({ ...record, createdAt: Date.now() - 60_000 }))
    expect(manager.read(id)?.status).toBe("failed")
  })
})

describe("jobs run in-process without a runner", { timeout: 40_000 }, () => {
  it("renders through the shell wrapper and records the files", async () => {
    const runtime = fakeRuntime()
    const scene = sceneIn(runtime)
    const manager = new JobManager(runtime)
    const started = manager.start("scene", scene, normaliseFinalSpec({}))
    const done = await until(() => { const r = manager.read(started.id); return r?.status === "done" ? r : null })
    expect(done.files[0]).toMatch(/frame_0001\.png$/)
    expect(done.progress).toBe(1)
    expect(existsSync(join(runtime.slotsDir, "slot-0"))).toBe(false)
  })

  it("reports a Blender failure", async () => {
    const runtime = fakeRuntime()
    const scene = sceneIn(runtime)
    writeFileSync(join(runtime.blenderDir, ".fake.json"), JSON.stringify({ jobFail: true }))
    const manager = new JobManager(runtime)
    const started = manager.start("scene", scene, normaliseFinalSpec({}))
    const failed = await until(() => { const r = manager.read(started.id); return r?.status === "failed" ? r : null })
    expect(failed.error).toMatch(/ended without a result/)
  })

  it("cancels a running job from another manager (another MCP process) and frees the slot", async () => {
    const runtime = fakeRuntime()
    const scene = sceneIn(runtime)
    writeFileSync(join(runtime.blenderDir, ".fake.json"), JSON.stringify({ jobMs: 30_000 }))
    const manager = new JobManager(runtime)
    const started = manager.start("scene", scene, normaliseFinalSpec({}))
    cleanup.push(() => manager.killAll())
    const running = await until(() => { const r = manager.read(started.id); return r?.status === "running" ? r : null })
    const other = new JobManager(runtime)
    expect(other.cancel(started.id)?.status).toBe("cancelled")
    await until(() => !pidAlive(running.pid!) || null, 15000).catch(() => undefined)
    await until(() => !existsSync(join(runtime.slotsDir, "slot-0")), 15000)
    expect(manager.read(started.id)?.status).toBe("cancelled")
    expect(pidAlive(running.pid!)).toBe(false)
  })
})

describe("the shell wrappers around Blender", { timeout: 40_000 }, () => {
  it("turn core dumps off for the interactive Blender", () => {
    const wrapped = blenderCommand("/bin/sh", ["-c", "ulimit -c"])
    const result = spawnSync(wrapped.command, wrapped.args, { encoding: "utf8" })
    expect(result.stdout.trim()).toBe("0")
  })

  it("turn core dumps off for a render job, and stop it at the time cap", async () => {
    const wrapped = jobCommand("/bin/sh", ["-c", "ulimit -c; sleep 30"], 2, process.pid)
    const child = spawn(wrapped.command, wrapped.args, { stdio: ["ignore", "pipe", "ignore"], detached: true })
    cleanup.push(() => { try { process.kill(-child.pid!, "SIGKILL") } catch { /* gone */ } })
    let out = ""
    child.stdout.on("data", (chunk) => { out += chunk })
    const started = Date.now()
    await new Promise<void>((resolve) => child.on("exit", () => resolve()))
    expect(out.trim()).toBe("0")
    expect(Date.now() - started).toBeLessThan(20_000)
  })

  it("kill Blender when the process that owns the job is gone (no orphan after a SIGKILL)", async () => {
    const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
    cleanup.push(() => owner.kill("SIGKILL"))
    const marker = join(fakeRuntime().toolsRoot, "..", "orphan.pid")
    mkdirSync(join(marker, ".."), { recursive: true })
    const wrapped = jobCommand("/bin/sh", ["-c", `echo $$ > ${marker}; sleep 60`], 600, owner.pid!)
    const wrapper = spawn(wrapped.command, wrapped.args, { stdio: "ignore", detached: true })
    cleanup.push(() => { try { process.kill(-wrapper.pid!, "SIGKILL") } catch { /* gone */ } })
    const blenderPid = Number(await until(() => (existsSync(marker) ? readFileSync(marker, "utf8").trim() : null)))
    expect(pidAlive(blenderPid)).toBe(true)
    owner.kill("SIGKILL")
    await until(() => !pidAlive(blenderPid) || null, 15000)
    expect(pidAlive(blenderPid)).toBe(false)
  })
})

describe("Blender's temp folders", () => {
  it("go to a scratch folder where old ones of killed sessions are swept", () => {
    const runtime = fakeRuntime()
    const env = blenderEnv(runtime)
    expect(env.TMPDIR).toBe(tempDirFor(runtime))
    const old = join(tempDirFor(runtime), "blender_old")
    const fresh = join(tempDirFor(runtime), "blender_fresh")
    mkdirSync(old, { recursive: true })
    mkdirSync(fresh, { recursive: true })
    const past = new Date(Date.now() - 10 * 3_600_000)
    utimesSync(old, past, past)
    sweepTemp(runtime)
    expect(existsSync(old)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
  })
})

