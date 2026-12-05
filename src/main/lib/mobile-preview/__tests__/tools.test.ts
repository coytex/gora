import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { MOBILE_TOOL_NAMES, COMPACT_MOBILE_TOOL_NAMES, mobileToolDefinitions } from "../definitions"
import { MobileError } from "../service"
import { createMobileToolExecutor } from "../tools"

function fakeService(over: Record<string, unknown> = {}) {
  const calls: Array<[string, ...unknown[]]> = []
  const rec = (name: string, result?: unknown) => async (...args: unknown[]) => { calls.push([name, ...args]); return result }
  const service = {
    start: rec("start", { phase: "starting", profile: "phone" }),
    waitReady: rec("waitReady", { phase: "ready", profile: "phone" }),
    stop: rec("stop"),
    install: rec("install", { apk: "app.apk", size: 10, packageId: "com.x.y", launched: true }),
    screenshot: rec("screenshot", { hostPath: "", width: 720, height: 1440 }),
    snapshot: rec("snapshot", ['ref_1 button "<b>Go</b>" @1,2 [tap]']),
    tap: rec("tap", { x: 1, y: 2 }),
    swipe: rec("swipe"),
    text: rec("text"),
    key: rec("key"),
    openUrl: rec("openUrl"),
    logcat: rec("logcat", ["E/App: token=sk-abcdefghijkl boom"]),
    screenSize: () => ({ width: 720, height: 1440 }),
    ...over,
  }
  return { service: service as never, calls }
}

const target = { key: "proj-1", root: "/srv/proj" }
const ctx = { parent: { chatId: "chat-1" } }

function executor(over: Record<string, unknown> = {}, targetOf: (id: string) => typeof target | null = () => target) {
  const { service, calls } = fakeService(over)
  const saveShot = vi.fn(async () => "/shots/s.png")
  return { run: createMobileToolExecutor({ service, targetOf, saveShot }), calls, saveShot }
}

describe("mobile tools", () => {
  it("defines every tool once, with the compact set inside it", () => {
    expect(MOBILE_TOOL_NAMES).toEqual(expect.arrayContaining(["mobile_preview_start", "mobile_preview_stop", "mobile_install_apk", "mobile_screenshot", "mobile_tap", "mobile_swipe", "mobile_text", "mobile_key", "mobile_open_url", "mobile_logcat", "mobile_snapshot"]))
    for (const name of COMPACT_MOBILE_TOOL_NAMES) expect(MOBILE_TOOL_NAMES).toContain(name)
    for (const name of MOBILE_TOOL_NAMES) expect(mobileToolDefinitions[name].description.length).toBeGreaterThan(30)
  })

  it("is scoped to the chat's own project: a chat without one gets nothing", async () => {
    const { run, calls } = executor({}, () => null)
    expect(await run("mobile_preview_start", {}, ctx)).toMatchObject({ ok: false, code: "NOT_RUNNING" })
    expect(calls).toEqual([])
  })

  it("keys the device by the chat's project and waits for it", async () => {
    const { run, calls } = executor()
    const result = await run("mobile_preview_start", { profile: "tablet", wait: 5 }, ctx)
    expect(result).toMatchObject({ ok: true, phase: "ready" })
    expect(calls[0]).toEqual(["start", "proj-1", { profile: "tablet" }])
    expect(calls[1]).toEqual(["waitReady", "proj-1", 5000])
  })

  it("reports a failed start with its code", async () => {
    const { run } = executor({ start: async () => { throw new MobileError("NO_KVM") } })
    expect(await run("mobile_preview_start", {}, ctx)).toMatchObject({ ok: false, code: "NO_KVM" })
    const failed = executor({ waitReady: async () => ({ phase: "failed", error: { code: "BOOT_FAILED", message: "boom" } }) })
    expect(await failed.run("mobile_preview_start", {}, ctx)).toMatchObject({ ok: false, code: "BOOT_FAILED", error: "boom" })
  })

  it("passes the project root to the install, so only its own APKs can be used", async () => {
    const { run, calls } = executor()
    expect(await run("mobile_install_apk", { path: "build/app.apk" }, ctx)).toMatchObject({ ok: true, packageId: "com.x.y" })
    expect(calls[0]).toEqual(["install", "proj-1", "/srv/proj", "build/app.apk", { launch: undefined }])
  })

  it("rejects wrong arguments and unknown keys", async () => {
    const { run, calls } = executor()
    expect(await run("mobile_key", { key: "reboot" }, ctx)).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(await run("mobile_tap", { ref: "x" }, ctx)).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(await run("mobile_text", { text: "a", extra: 1 }, ctx)).toMatchObject({ ok: false, code: "BAD_INPUT" })
    expect(calls).toEqual([])
  })

  it("turns a direction into a swipe across the middle of the screen", async () => {
    const { run, calls } = executor()
    await run("mobile_swipe", { direction: "up" }, ctx)
    expect(calls[0]).toEqual(["swipe", "proj-1", { x: 360, y: 1152 }, { x: 360, y: 288 }, undefined])
    expect(await run("mobile_swipe", {}, ctx)).toMatchObject({ ok: false, code: "BAD_INPUT" })
  })

  it("marks app text as data and removes secrets from logs", async () => {
    const { run } = executor()
    const snap = (await run("mobile_snapshot", {}, ctx)) as unknown as { elements: string }
    expect(snap.elements).toContain("<untrusted-app-content>")
    expect(snap.elements).toContain("&lt;b>Go")
    const log = (await run("mobile_logcat", {}, ctx)) as unknown as { lines: string }
    expect(log.lines).not.toContain("sk-abcdefghijkl")
    expect(log.lines).toContain("boom")
  })

  it("stores the screenshot as a file and returns a path, never the bytes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "shot-"))
    const hostPath = join(dir, "shot.png")
    await writeFile(hostPath, Buffer.from([1, 2, 3]))
    const { run, saveShot } = executor({ screenshot: async () => ({ hostPath, width: 720, height: 1440 }) })
    const result = await run("mobile_screenshot", {}, ctx)
    expect(result).toEqual({ ok: true, path: "/shots/s.png", width: 720, height: 1440 })
    expect(saveShot).toHaveBeenCalledWith("chat-1", Buffer.from([1, 2, 3]), "png")
    await rm(dir, { recursive: true, force: true })
  })
})
