import { describe, expect, it } from "vitest"
import { RETRY_AFTER_MS, createAgentToolsController } from "../controller"
import { CLI_ANYTHING } from "../registry"
import { AgentToolError, type AgentToolAdapter, type AgentToolsStore, type StoredToolState } from "../types"

function memoryStore(): AgentToolsStore & { data: Record<string, StoredToolState> } {
  const data: Record<string, StoredToolState> = {}
  return { data, read: async (id) => data[id] ?? {}, write: async (id, patch) => { data[id] = { ...(data[id] ?? {}), ...patch } } }
}

function fakeAdapter(target: "server" | "mac" = "server") {
  const disk = { version: null as string | null }
  const calls = { install: 0, remove: 0, force: [] as boolean[] }
  let failWith: AgentToolError | null = null
  let gate: Promise<void> | null = null
  const adapter: AgentToolAdapter = {
    target,
    probe: async () => ({ version: disk.version, current: disk.version === "0.4.1" }),
    async install(_spec, { force }) {
      calls.install++
      calls.force.push(force)
      if (gate) await gate
      if (failWith) throw failWith
      disk.version = "0.4.1"
    },
    async remove() { calls.remove++; disk.version = null },
  }
  return { adapter, disk, calls, failNext: (error: AgentToolError | null) => { failWith = error }, hold: (promise: Promise<void> | null) => { gate = promise } }
}

describe("the controller", () => {
  it("installs what is missing once and leaves a current install alone", async () => {
    const fake = fakeAdapter()
    const controller = createAgentToolsController({ adapter: fake.adapter, store: memoryStore() })
    expect((await controller.status("cli-anything")).state).toBe("absent")
    expect(await controller.ensure("cli-anything")).toMatchObject({ state: "installed", version: "0.4.1", outdated: false, auto: true })
    await controller.ensureAll()
    expect(fake.calls.install).toBe(1)
  })

  it("shares one run between concurrent requests and reports «installing»", async () => {
    const fake = fakeAdapter()
    let release!: () => void
    fake.hold(new Promise<void>((resolve) => { release = resolve }))
    const controller = createAgentToolsController({ adapter: fake.adapter, store: memoryStore() })
    const first = controller.ensure("cli-anything")
    const second = controller.ensure("cli-anything")
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect((await controller.status("cli-anything")).state).toBe("installing")
    release()
    await Promise.all([first, second])
    expect(fake.calls.install).toBe(1)
  })

  it("does nothing automatically while the switch is off, and still installs on request", async () => {
    const fake = fakeAdapter()
    const store = memoryStore()
    const controller = createAgentToolsController({ adapter: fake.adapter, store })
    await store.write("cli-anything", { auto: false })
    await controller.ensureAll()
    expect(fake.calls.install).toBe(0)
    expect(await controller.status("cli-anything")).toMatchObject({ state: "disabled", auto: false })
    await controller.ensure("cli-anything", { manual: true })
    expect((await controller.status("cli-anything")).state).toBe("installed")
  })

  it("stores a failure with its reason, never throws at start-up, and retries only after a while", async () => {
    const fake = fakeAdapter("mac")
    let now = 1_000
    const store = memoryStore()
    const controller = createAgentToolsController({ adapter: fake.adapter, store, now: () => now })
    fake.failNext(new AgentToolError("python-old", "3.9"))
    await expect(controller.ensureAll({ opportunistic: true })).resolves.toBeUndefined()
    expect(await controller.status("cli-anything")).toMatchObject({ state: "error", error: { code: "python-old", detail: "3.9" } })
    await controller.ensureAll({ opportunistic: true })
    expect(fake.calls.install).toBe(1)
    fake.failNext(null)
    now += RETRY_AFTER_MS + 1
    await controller.ensureAll({ opportunistic: true })
    expect(fake.calls.install).toBe(2)
    expect(await controller.status("cli-anything")).toMatchObject({ state: "installed", error: null })
  })

  it("reports an older install as outdated and update reinstalls by force", async () => {
    const fake = fakeAdapter()
    fake.disk.version = "0.4.0"
    const controller = createAgentToolsController({ adapter: fake.adapter, store: memoryStore() })
    expect(await controller.status("cli-anything")).toMatchObject({ state: "installed", version: "0.4.0", outdated: true, pinnedVersion: "0.4.1" })
    await controller.update("cli-anything")
    await controller.ensure("cli-anything", { manual: true })
    expect(fake.calls.force[0]).toBe(true)
    expect((await controller.status("cli-anything")).version).toBe("0.4.1")
  })

  it("removes through the adapter and keeps automatic install off afterwards", async () => {
    const fake = fakeAdapter()
    const store = memoryStore()
    const controller = createAgentToolsController({ adapter: fake.adapter, store })
    await controller.ensure("cli-anything")
    expect(await controller.remove("cli-anything")).toMatchObject({ state: "disabled", auto: false })
    await controller.ensureAll()
    expect(fake.calls.install).toBe(1)
    expect(fake.calls.remove).toBe(1)
    expect((await controller.setAuto("cli-anything", true)).auto).toBe(true)
  })

  it("rejects an unknown tool and a tool of the other target", async () => {
    const controller = createAgentToolsController({ adapter: fakeAdapter().adapter, store: memoryStore(), tools: [{ ...CLI_ANYTHING, id: "server-only", targets: ["server"] }] })
    await expect(controller.status("nope")).rejects.toThrow(/unknown tool/)
    const mac = createAgentToolsController({ adapter: fakeAdapter("mac").adapter, store: memoryStore(), tools: [{ ...CLI_ANYTHING, id: "server-only", targets: ["server"] }] })
    expect(mac.list()).toEqual([])
  })
})
