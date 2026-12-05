import { describe, expect, it } from "vitest"
import { canTransition, InvalidTransitionError, LocalModelRegistry, memoryRegistryStore, STATUS_TRANSITIONS } from "../registry"
import type { LocalModelRecord, LocalModelStatus } from "../types"

const record = (id: string, patch: Partial<LocalModelRecord> = {}): LocalModelRecord => ({
  id, target: "server", name: id, repo: "a/b", quant: "Q4_K_M", files: [{ path: "m.gguf", name: "m.gguf", size: 1, sha256: null }], sizeBytes: 1,
  contextSize: 32768, threads: 8, port: 20999, container: `gora-lm-${id}`, image: "img", alias: id, baseUrl: "http://x/v1", memLimitBytes: 1,
  status: "downloading", error: null, toolCalls: "unknown", providerId: null, totalParamsB: null, activeParamsB: null, createdAt: 1, updatedAt: 1, ...patch,
})

describe("registry state machine", () => {
  it("walks downloading → verifying → starting → running ⇄ stopped", () => {
    const registry = new LocalModelRegistry(memoryRegistryStore(), () => 5)
    registry.add(record("m"))
    for (const next of ["verifying", "starting", "running", "stopped", "starting", "running"] as LocalModelStatus[]) {
      expect(registry.transition("m", next).status).toBe(next)
    }
    expect(registry.get("m")?.updatedAt).toBe(5)
  })

  it("refuses jumps such as downloading → running or running → downloading", () => {
    const registry = new LocalModelRegistry(memoryRegistryStore())
    registry.add(record("m"))
    expect(() => registry.transition("m", "running")).toThrow(InvalidTransitionError)
    registry.transition("m", "error", { error: "boom" })
    expect(registry.get("m")).toMatchObject({ status: "error", error: "boom" })
    expect(() => registry.transition("m", "verifying")).toThrow(InvalidTransitionError)
    // A failed install resumes by downloading again, and the error clears.
    expect(registry.transition("m", "downloading").error).toBeNull()
  })

  it("lets every status fail, and only an error resume a download", () => {
    for (const status of Object.keys(STATUS_TRANSITIONS) as LocalModelStatus[]) {
      if (status !== "error") expect(canTransition(status, "error")).toBe(true)
      expect(canTransition(status, "downloading")).toBe(status === "error" || status === "downloading")
    }
  })

  it("turns jobs that were in flight into resumable errors after a restart", () => {
    const registry = new LocalModelRegistry(memoryRegistryStore())
    registry.add(record("d", { status: "downloading" }))
    registry.add(record("v", { status: "verifying" }))
    registry.add(record("s", { status: "starting" }))
    registry.add(record("r", { status: "running" }))
    registry.add(record("p", { status: "stopped" }))
    expect(registry.recoverInterrupted("interrupted").sort()).toEqual(["d", "s", "v"])
    expect(registry.list().map((m) => [m.id, m.status]).sort()).toEqual([["d", "error"], ["p", "stopped"], ["r", "running"], ["s", "error"], ["v", "error"]])
    expect(registry.get("d")?.error).toBe("interrupted")
  })

  it("persists through the store, lists used ports and removes entries", () => {
    const store = memoryRegistryStore()
    const registry = new LocalModelRegistry(store)
    registry.add(record("a", { port: 20999 }))
    registry.add(record("b", { port: 20998 }))
    expect(() => registry.add(record("a"))).toThrow()
    expect(new LocalModelRegistry(store).usedPorts()).toEqual(new Set([20999, 20998]))
    expect(registry.remove("a")).toBe(true)
    expect(registry.remove("a")).toBe(false)
    expect(store.read().models.map((m) => m.id)).toEqual(["b"])
  })

  it("starts empty from a missing or foreign document", () => {
    expect(memoryRegistryStore({ version: 2 } as never).read()).toEqual({ version: 1, models: [] })
  })
})
