import { afterEach, describe, expect, it, vi } from "vitest"
import { runningStartupSteps, startupMark, startStartupLoopWatch, startupStep, startupStepSync, stopStartupLoopWatch } from "./startup-steps"

afterEach(() => {
  stopStartupLoopWatch()
  vi.restoreAllMocks()
})

const lines = (spy: { mock: { calls: unknown[][] } }): string[] => spy.mock.calls.map((call) => String(call[0]))

describe("startup step timing", () => {
  it("logs one duration line per step, with the name and no content", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    expect(startupStepSync("menu", () => 7)).toBe(7)
    await expect(startupStep("server-connection", async () => "ok")).resolves.toBe("ok")
    const written = lines(log)
    expect(written[0]).toMatch(/^\[startup\] menu \d+ms$/)
    expect(written[1]).toMatch(/^\[startup\] server-connection \d+ms$/)
  })

  it("marks a point of the launch with the time since the process started", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    startupMark("window-shown")
    expect(lines(log)[0]).toMatch(/^\[startup\] window-shown at \d+ms$/)
  })

  it("still logs when a step throws, and marks a slow one", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    expect(() => startupStepSync("boom", () => { throw new Error("secret detail") })).toThrow("secret detail")
    await expect(startupStep("slow", () => new Promise<void>((resolve) => setTimeout(resolve, 300)))).resolves.toBeUndefined()
    const written = lines(log)
    expect(written[0]).toMatch(/^\[startup\] boom \d+ms$/)
    expect(written.join("\n")).not.toContain("secret detail")
    expect(written[1]).toMatch(/^\[startup\] slow \d+ms \(slow\)$/)
    expect(runningStartupSteps()).toEqual([])
  })

  it("names the step that was running while the event loop was blocked", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    startStartupLoopWatch()
    await startupStep("keychain", async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 80))
      const until = Date.now() + 450
      while (Date.now() < until) { /* block the loop like a native prompt would */ }
      await new Promise<void>((resolve) => setTimeout(resolve, 120))
    })
    const blocked = lines(log).find((line) => line.startsWith("[startup] loop blocked"))
    expect(blocked).toMatch(/^\[startup\] loop blocked \d+ms \(during keychain\)$/)
  })
})
