import { afterEach, describe, expect, it, vi } from "vitest"
import type { StudioSubmitResult } from "../adapters/types"
import type { StudioEngines } from "../engines/types"
import { StudioFailure } from "../errors"
import { LOCAL_RESTARTED_KEY } from "../jobs"
import { createStudioLanes } from "../lanes"
import { PNG, newRow } from "./harness"
import { imageModelFor, localModel, rigWith, type Rig } from "./jobs-pipeline-rig"

let rig: Rig | undefined
afterEach(() => rig?.env.cleanup())

const png: StudioSubmitResult = { state: "done", files: [{ kind: "bytes", bytes: PNG }] }

/** A promise whose resolution the test controls. */
function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

const engines = (over: Partial<Pick<StudioEngines, "acquire" | "onRestartInterrupted">> = {}) => {
  const released: string[] = []
  const acquire = vi.fn<StudioEngines["acquire"]>(async (engineId) => ({ baseUrl: "http://172.21.0.1:20001", apiKey: "k", release: () => { released.push(engineId) } }))
  const onRestartInterrupted = vi.fn<StudioEngines["onRestartInterrupted"]>(async () => {})
  return {
    acquire: (over.acquire ?? acquire) as typeof acquire,
    onRestartInterrupted: (over.onRestartInterrupted ?? onRestartInterrupted) as typeof onRestartInterrupted,
    released, acquireSpy: acquire,
  }
}

describe("studio jobs: lanes", () => {
  it("runs 4 cloud, 1 heavy, 1 light and 1 attach job at once, and a second heavy job waits for the first", async () => {
    const hold = gate()
    const started: string[] = []
    const submit = (name: string) => async () => { started.push(name); await hold.promise; return png }
    const heavy = localModel({ id: "sdcpp/a" }, "heavy", "sdcpp")
    const light = localModel({ id: "speaches/b" }, "light", "speaches")
    const attach = localModel({ id: "voice/c" }, "attach", "voice-server")
    const cloud = imageModelFor("openrouter", "cloud-1")
    rig = rigWith({
      models: [cloud, heavy, light, attach],
      adapters: {
        openrouter: { submit: submit("cloud") },
        "local-server": { submit: async (_k, model) => { started.push(model.id); await hold.promise; return png } },
      },
    })
    for (let i = 0; i < 5; i += 1) rig.run({ provider: "openrouter", model: "cloud-1" })
    const h1 = rig.run({ provider: "local-server", model: "sdcpp/a" })
    const h2 = rig.run({ provider: "local-server", model: "sdcpp/a" })
    rig.run({ provider: "local-server", model: "speaches/b" })
    rig.run({ provider: "local-server", model: "voice/c" })
    // 4 cloud + 1 heavy + 1 light + 1 attach: seven submits at once; the fifth cloud and the second heavy job wait.
    await vi.waitFor(() => expect(started).toHaveLength(7))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toHaveLength(7)
    expect(started.filter((name) => name === "cloud")).toHaveLength(4)
    expect(started.filter((name) => name === "sdcpp/a")).toHaveLength(1)
    expect(rig.row(h2).status).toBe("queued")
    hold.open()
    await rig.finished(h1)
    await rig.finished(h2)
    await vi.waitFor(() => expect(started).toHaveLength(9))
  })

  it("does not let a waiting heavy job hold up a cloud job queued behind it", async () => {
    const hold = gate()
    const order: string[] = []
    rig = rigWith({
      models: [imageModelFor("openrouter", "cloud-1"), localModel({ id: "sdcpp/a" }, "heavy", "sdcpp")],
      adapters: {
        openrouter: { submit: async () => { order.push("cloud"); return png } },
        "local-server": { submit: async () => { order.push("heavy"); await hold.promise; return png } },
      },
    })
    rig.run({ provider: "local-server", model: "sdcpp/a" })
    await vi.waitFor(() => expect(order).toEqual(["heavy"]))
    const second = rig.run({ provider: "local-server", model: "sdcpp/a" })
    const cloud = rig.run({ provider: "openrouter", model: "cloud-1" })
    await rig.finished(cloud)
    expect(order).toEqual(["heavy", "cloud"])
    expect(rig.row(second).status).toBe("queued")
    hold.open()
    await rig.finished(second)
  })

  it("takes another lane layout when given one", async () => {
    const hold = gate()
    const started: number[] = []
    rig = rigWith({
      models: [localModel({ id: "sdcpp/a" }, "heavy", "sdcpp")],
      adapters: { "local-server": { submit: async () => { started.push(1); await hold.promise; return png } } },
      deps: { lanes: createStudioLanes({ heavy: 2 }) },
    })
    for (let i = 0; i < 3; i += 1) rig.run()
    await vi.waitFor(() => expect(started).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toHaveLength(2)
    hold.open()
    await vi.waitFor(() => expect(started).toHaveLength(3))
  })

  it("starts a canceled-while-queued job never, and frees its place for the next", async () => {
    const hold = gate()
    const seen: string[] = []
    rig = rigWith({
      models: [localModel({ id: "sdcpp/a" }, "heavy", "sdcpp")],
      adapters: { "local-server": { submit: async (_k, _m, request) => { seen.push(request.prompt); await hold.promise; return png } } },
    })
    rig.run({ prompt: "one" })
    const two = rig.run({ prompt: "two" })
    const three = rig.run({ prompt: "three" })
    await vi.waitFor(() => expect(seen).toEqual(["one"]))
    await rig.jobs.cancel(two)
    hold.open()
    await rig.finished(three)
    expect(seen).toEqual(["one", "three"])
    expect(rig.row(two).status).toBe("canceled")
  })
})

describe("studio jobs: local providers", () => {
  it("needs no key, asks the adapter whether the engine can take work, and prices nothing", async () => {
    const available = vi.fn(async () => ({ ok: true, reasonKey: null }))
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => png, available } } })
    const id = rig.run()
    await rig.finished(id)
    expect(available).toHaveBeenCalled()
    expect(rig.row(id)).toMatchObject({ status: "done", costUsd: null, costEstimated: false })
    // The key given to a keyless adapter is empty.
    expect(rig.spies["local-server"]!.submit.mock.calls[0]![0]).toBe("")
  })

  it("fails with engine-unavailable, without submitting, when the adapter says no", async () => {
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { available: async () => ({ ok: false, reasonKey: "studioEngines.notInstalled" }) } } })
    const id = rig.run()
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "failed", error: { code: "engine-unavailable", message: "studioEngines.notInstalled" } })
    expect(rig.spies["local-server"]!.submit).not.toHaveBeenCalled()
  })

  it("fails with engine-unavailable when keys give nothing for a local provider (demo mode)", async () => {
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => png } }, deps: { keys: { resolve: async () => null, save: async () => {} } } })
    const id = rig.run()
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "failed", error: { code: "engine-unavailable" } })
  })

  it("starts the engine through acquire before the request and releases it when the job ends", async () => {
    const e = engines()
    const order: string[] = []
    e.acquire.mockImplementation(async (engineId: string) => { order.push(`acquire ${engineId}`); return { baseUrl: "http://x", apiKey: null, release: () => order.push("release") } })
    rig = rigWith({
      models: [localModel({ id: "speaches/b" }, "light", "speaches")],
      adapters: { "local-server": { submit: async () => { order.push("submit"); return png } } },
      deps: { engines: e },
    })
    const id = rig.run()
    await rig.finished(id)
    await vi.waitFor(() => expect(order).toEqual(["acquire speaches", "submit", "release"]))
    expect(rig.row(id).status).toBe("done")
  })

  it("releases the engine when the job fails or is canceled", async () => {
    const e = engines()
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => { throw new StudioFailure("engine-out-of-memory", "killed") } } }, deps: { engines: e } })
    const id = rig.run()
    await rig.finished(id)
    expect(rig.row(id)).toMatchObject({ status: "failed", error: { code: "engine-out-of-memory" } })
    await vi.waitFor(() => expect(e.released).toEqual(["sdcpp"]))
    rig.env.cleanup()

    const hold = gate()
    const e2 = engines()
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async (_k, _m, _r, _i, signal) => { await Promise.race([hold.promise, new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))]); return png } } }, deps: { engines: e2 } })
    const running = rig.run()
    await vi.waitFor(() => expect(rig!.row(running).status).toBe("running"))
    await vi.waitFor(() => expect(e2.acquireSpy).toHaveBeenCalled())
    await rig.jobs.cancel(running)
    await vi.waitFor(() => expect(e2.released).toEqual(["sdcpp"]))
    expect(rig.row(running).status).toBe("canceled")
  })

  it("passes an engine failure through, and wraps any other acquire error as engine-unavailable", async () => {
    rig = rigWith({
      models: [localModel()], adapters: { "local-server": { submit: async () => png } },
      deps: { engines: engines({ acquire: async () => { throw new StudioFailure("engine-not-installed", "not installed") } }) },
    })
    const a = rig.run()
    await rig.finished(a)
    expect(rig.row(a)).toMatchObject({ status: "failed", error: { code: "engine-not-installed" } })
    rig.env.cleanup()

    rig = rigWith({
      models: [localModel()], adapters: { "local-server": { submit: async () => png } },
      deps: { engines: engines({ acquire: async () => { throw new Error("docker socket gone") } }) },
    })
    const b = rig.run()
    await rig.finished(b)
    expect(rig.row(b)).toMatchObject({ status: "failed", error: { code: "engine-unavailable", message: "docker socket gone" } })
    expect(rig.spies["local-server"]!.submit).not.toHaveBeenCalled()
  })

  it("does not blame a provider charge when a local request fails in an unclear way", async () => {
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => { throw new StudioFailure("unreachable", "connect ECONNREFUSED") } } } })
    const id = rig.run()
    await rig.finished(id)
    expect(rig.row(id).error).toMatchObject({ code: "unreachable", message: "connect ECONNREFUSED" })
    expect(rig.row(id).error!.message).not.toMatch(/charged/)
  })

  it("marks the row as running with a local marker (no provider reference) while the engine works", async () => {
    const hold = gate()
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => { await hold.promise; return png } } } })
    const id = rig.run()
    await vi.waitFor(() => expect(rig!.env.store.get(id)!.ref).toMatchObject({ localPending: "1", engine: "sdcpp", retried: "0" }))
    hold.open()
    await rig.finished(id)
    expect(rig.env.store.get(id)!.ref).toBeNull()
  })

  it("keeps a local engine's own job reference, polls it, and resumes it after a restart without re-queuing", async () => {
    rig = rigWith({
      models: [localModel()],
      adapters: { "local-server": { submit: async () => ({ state: "pending", ref: { id: "sd-1" } }), poll: async () => ({ state: "done", files: [{ kind: "bytes", bytes: PNG }] }) } },
    })
    const id = rig.run()
    await rig.finished(id)
    expect(rig.row(id).status).toBe("done")
    rig.env.cleanup()

    rig = rigWith({ models: [localModel()], adapters: { "local-server": { poll: async () => ({ state: "done", files: [{ kind: "bytes", bytes: PNG }] }) } }, deps: { engines: engines() } })
    const row = newRow({ provider: "local-server", model: "sdcpp/model" })
    rig.env.store.insert(row)
    rig.env.store.update(row.id, { status: "running", startedAt: rig.env.now(), ref: { id: "sd-9" } })
    rig.jobs.start()
    await rig.finished(row.id)
    expect(rig.row(row.id).status).toBe("done")
    expect(rig.spies["local-server"]!.submit).not.toHaveBeenCalled()
  })
})

describe("studio jobs: local restart", () => {
  const interrupted = (r: Rig, ref: Record<string, string> | null) => {
    const row = newRow({ provider: "local-server", model: "sdcpp/model" })
    r.env.store.insert(row)
    r.env.store.update(row.id, { status: "running", startedAt: r.env.now(), ...(ref ? { ref } : {}) })
    return row.id
  }

  it("restarts the engine, then queues the job once more and runs it to the end", async () => {
    const order: string[] = []
    const e = engines()
    e.onRestartInterrupted.mockImplementation(async (engineId: string) => { order.push(`restart ${engineId}`) })
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => { order.push("submit"); return png } } }, deps: { engines: e } })
    const id = interrupted(rig, { localPending: "1", engine: "sdcpp", retried: "0" })
    rig.jobs.start()
    // Queued at once, with the notice key and the retry flag; it joins the queue only after the engine restarted.
    expect(rig.row(id)).toMatchObject({ status: "queued", error: { code: "interrupted-local", message: LOCAL_RESTARTED_KEY } })
    expect(rig.env.store.get(id)!.ref).toMatchObject({ retried: "1" })
    await rig.finished(id)
    expect(order).toEqual(["restart sdcpp", "submit"])
    expect(rig.row(id)).toMatchObject({ status: "done", error: null })
    expect(e.onRestartInterrupted).toHaveBeenCalledTimes(1)
  })

  it("treats a local running row with no reference at all the same way", async () => {
    const e = engines()
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => png } }, deps: { engines: e } })
    const id = interrupted(rig, null)
    rig.jobs.start()
    await rig.finished(id)
    expect(rig.row(id).status).toBe("done")
    // With no marker there is no engine to name, so none is restarted; the job still runs again.
    expect(e.onRestartInterrupted).not.toHaveBeenCalled()
  })

  it("fails with interrupted-local when the retry was interrupted as well, without restarting anything", async () => {
    const e = engines()
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => png } }, deps: { engines: e } })
    const id = interrupted(rig, { localPending: "1", engine: "sdcpp", retried: "1" })
    rig.jobs.start()
    expect(rig.row(id)).toMatchObject({ status: "failed", error: { code: "interrupted-local" } })
    expect(rig.env.store.get(id)!.ref).toBeNull()
    expect(e.onRestartInterrupted).not.toHaveBeenCalled()
    expect(rig.spies["local-server"]!.submit).not.toHaveBeenCalled()
  })

  it("still re-queues when restarting the engine fails", async () => {
    const e = engines({ onRestartInterrupted: async () => { throw new Error("docker down") } })
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => png } }, deps: { engines: e } })
    const id = interrupted(rig, { localPending: "1", engine: "sdcpp", retried: "0" })
    rig.jobs.start()
    await rig.finished(id)
    expect(rig.row(id).status).toBe("done")
  })

  it("fails a job whose second run is interrupted again, after the first retry", async () => {
    const hold = gate()
    const e = engines()
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => { await hold.promise; return png } } }, deps: { engines: e } })
    const id = interrupted(rig, { localPending: "1", engine: "sdcpp", retried: "0" })
    rig.jobs.start()
    await vi.waitFor(() => expect(rig!.env.store.get(id)!.ref).toMatchObject({ localPending: "1", retried: "1" }))
    await vi.waitFor(() => expect(rig!.row(id).status).toBe("running"))
    // Gora restarts again while the retry runs: the marker still says «retried».
    rig.jobs.stop()
    const second = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => png } }, deps: { engines: e } })
    const copy = newRow({ provider: "local-server", model: "sdcpp/model" })
    second.env.store.insert(copy)
    second.env.store.update(copy.id, { status: "running", startedAt: second.env.now(), ref: rig.env.store.get(id)!.ref! })
    second.jobs.start()
    expect(second.row(copy.id)).toMatchObject({ status: "failed", error: { code: "interrupted-local" } })
    second.env.cleanup()
    hold.open()
  })

  it("does not run a held job that was canceled while its engine restarted", async () => {
    const hold = gate()
    const e = engines({ onRestartInterrupted: async () => { await hold.promise } })
    rig = rigWith({ models: [localModel()], adapters: { "local-server": { submit: async () => png } }, deps: { engines: e } })
    const id = interrupted(rig, { localPending: "1", engine: "sdcpp", retried: "0" })
    rig.jobs.start()
    await rig.jobs.cancel(id)
    hold.open()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(rig.row(id).status).toBe("canceled")
    expect(rig.spies["local-server"]!.submit).not.toHaveBeenCalled()
  })

  it("leaves the cloud rule unchanged: a cloud row mid-request is interrupted, not retried", async () => {
    rig = rigWith({ models: [imageModelFor("openrouter", "cloud-1")], adapters: { openrouter: { submit: async () => png } }, deps: { engines: engines() } })
    const row = newRow({ provider: "openrouter", model: "cloud-1" })
    rig.env.store.insert(row)
    rig.env.store.update(row.id, { status: "running", startedAt: rig.env.now() })
    rig.jobs.start()
    expect(rig.row(row.id)).toMatchObject({ status: "failed", error: { code: "interrupted" } })
  })
})
