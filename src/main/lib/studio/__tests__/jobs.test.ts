import { afterEach, describe, expect, it, vi } from "vitest"
import { STUDIO_LIMITS, type StudioGeneration, type StudioModel } from "../../../../shared/studio"
import { STUDIO_IMAGE_KIND, STUDIO_OWNER, STUDIO_VIDEO_KIND } from "../../assets/ids"
import type { StudioAdapter, StudioPollResult, StudioSubmitResult } from "../adapters/types"
import { StudioFailure } from "../errors"
import { createStudioJobs, INTERRUPTED_MESSAGE, JOB_TIMEOUT_MS, POLL_INTERVAL_MS } from "../jobs"
import { adaptersWith, imageModel, keysWith, newRow, PNG, setup, videoModel } from "./harness"

let env: ReturnType<typeof setup>
afterEach(() => env?.cleanup())

const pngFile = { kind: "bytes", bytes: PNG } as const
const done = (extra: Partial<Extract<StudioSubmitResult, { state: "done" }>> = {}): StudioSubmitResult => ({ state: "done", files: [pngFile], ...extra })

interface Options {
  model?: StudioModel
  submit?: StudioAdapter["submit"]
  poll?: StudioAdapter["poll"]
  cancel?: StudioAdapter["cancel"]
  keys?: ReturnType<typeof keysWith>
  download?: Parameters<typeof createStudioJobs>[0]["download"]
}

function rig(options: Options = {}) {
  env = setup()
  const sleeps: number[] = []
  const submit = vi.fn(options.submit ?? (async () => done()))
  const poll = vi.fn(options.poll ?? (async () => { throw new Error("unexpected poll") }))
  const cancel = options.cancel === undefined ? vi.fn(async () => {}) : options.cancel
  const adapters = adaptersWith({ openrouter: { submit, poll, cancel, downloadAuthorization: (key, url) => (url.hostname === "api.provider.test" ? `Bearer ${key}` : null) } })
  const model = options.model ?? imageModel()
  const jobs = createStudioJobs({
    store: env.store, adapters, keys: options.keys ?? keysWith(), catalogs: { find: async () => model }, assets: env.assets,
    now: env.now, // A real macrotask per wait: a poll loop that never ends must not starve the cancel that stops it.
    sleep: async (ms) => { sleeps.push(ms); env.advance(ms); await new Promise((resolve) => setTimeout(resolve, 0)) }, probeVideo: async () => ({ width: 1280, height: 720, durationSec: 4 }),
    download: options.download, log: () => {},
  })
  /** Queue a row and let the runner start it. */
  const run = (over: Parameters<typeof newRow>[0] = {}) => {
    const row = newRow({ kind: model.kind, model: model.id, ...over })
    env.store.insert(row)
    jobs.enqueue(row.id)
    return row.id
  }
  const finished = (id: string) => vi.waitFor(() => { expect(env.store.get(id)!.generation.status).not.toMatch(/^(queued|running)$/) })
  const row = (id: string): StudioGeneration => env.store.get(id)!.generation
  return { jobs, submit, poll, cancel, sleeps, run, finished, row, adapters }
}

describe("studio jobs: synchronous providers", () => {
  it("runs a queued job to done: the picture lands in the asset store with its size, and the estimate is marked", async () => {
    const r = rig()
    const id = r.run({ params: { aspectRatio: "16:9", resolution: "2K", duration: null, count: 2, audio: null, seed: 3 } })
    await r.finished(id)
    const g = r.row(id)
    expect(g).toMatchObject({ status: "done", error: null, progress: 1, costUsd: 0.04, costEstimated: true })
    expect(g.startedAt).not.toBeNull()
    expect(g.finishedAt).not.toBeNull()
    expect(g.outputs).toHaveLength(1)
    expect(g.outputs[0]).toMatchObject({ mime: "image/png", bytes: PNG.length, width: 640, height: 480, durationSec: null })
    const asset = env.assets.get(g.outputs[0]!.assetId)!
    expect(asset).toMatchObject({ kind: STUDIO_IMAGE_KIND, ownerType: STUDIO_OWNER, ownerId: id, mime: "image/png", size: PNG.length })
    expect(env.assets.resolveFile(asset.id)).not.toBeNull()
    expect(r.submit).toHaveBeenCalledTimes(1)
    expect(r.submit.mock.calls[0]![2]).toMatchObject({ prompt: "a fox", count: 2, aspectRatio: "16:9", resolution: "2K", seed: 3, kind: "image", audioKind: null })
  })

  it("prefers the provider's own cost over the estimate", async () => {
    const r = rig({ submit: async () => done({ costUsd: 0.0123 }) })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ costUsd: 0.0123, costEstimated: false })
  })

  it("leaves the cost empty when there is neither a figure nor a price", async () => {
    const r = rig({ model: imageModel({ price: null }) })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "done", costUsd: null, costEstimated: false })
  })

  it("passes the reference pictures to the provider as bytes", async () => {
    const r = rig()
    const ref = await env.assets.createFromBuffer({ kind: "studio-input", ownerType: STUDIO_OWNER, name: "ref.png", mime: "image/png", data: PNG })
    const id = r.run({ inputAssetIds: [ref.id] })
    await r.finished(id)
    expect(r.submit.mock.calls[0]![3]).toEqual({ images: [{ mime: "image/png", bytes: PNG }], audio: null })
    expect(r.row(id).status).toBe("done")
  })

  it("fails the job, once, when a reference picture is gone", async () => {
    const r = rig()
    const id = r.run({ inputAssetIds: ["missing0000000000"] })
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "failed", error: { code: "bad-request" } })
    expect(r.submit).not.toHaveBeenCalled()
  })

  it("never retries a submit, whatever it ended with", async () => {
    for (const error of [new StudioFailure("rate-limited", "slow", 1000), new StudioFailure("provider-error", "502"), new StudioFailure("timeout"), Object.assign(new TypeError("fetch failed"), { cause: new Error("ECONNRESET") })]) {
      const r = rig({ submit: async () => { throw error } })
      const id = r.run()
      await r.finished(id)
      expect(r.row(id).status).toBe("failed")
      expect(r.submit).toHaveBeenCalledTimes(1)
      expect(r.sleeps).toEqual([])
      env.cleanup()
    }
  })

  it("stores the provider's failure, with the key redacted", async () => {
    const r = rig({ submit: async () => { throw new StudioFailure("moderation", "Blocked by safety") } })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "failed", error: { code: "moderation", message: "Blocked by safety" } })
    const net = rig({ submit: async () => { throw new Error("connect ECONNREFUSED while sending Bearer sk-or-test-key-0123456789") } })
    const id2 = net.run()
    await net.finished(id2)
    const stored = JSON.stringify(net.row(id2).error)
    expect(stored).not.toContain("sk-or-test-key-0123456789")
  })

  it("fails with no-key when the provider has none any more", async () => {
    const r = rig({ keys: keysWith({}) })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "failed", error: { code: "no-key" } })
    expect(r.submit).not.toHaveBeenCalled()
  })

  it("keeps the good picture and notes the one that is not an image", async () => {
    const r = rig({ submit: async () => done({ files: [pngFile, { kind: "bytes", bytes: Buffer.from("<html>nope</html>") }] }) })
    const id = r.run({ params: { aspectRatio: null, resolution: null, duration: null, count: 2, audio: null, seed: null } })
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "done", error: { code: "download-failed" } })
    expect(r.row(id).outputs).toHaveLength(1)

    const only = rig({ submit: async () => done({ files: [{ kind: "bytes", bytes: Buffer.from("<html>nope</html>") }] }) })
    const badId = only.run()
    await only.finished(badId)
    expect(only.row(badId)).toMatchObject({ status: "failed", error: { code: "download-failed" }, outputs: [] })
  })
})

describe("studio jobs: downloads", () => {
  it("downloads URL outputs, asking the adapter for the authorization of each hop", async () => {
    const seen: (string | null)[] = []
    const r = rig({
      submit: async () => done({ files: [{ kind: "url", url: "https://api.provider.test/a.png" }] }),
      download: async (url, options) => {
        seen.push(options.authorization!(new URL(url)), options.authorization!(new URL("https://other.test/x")))
        const { writeFile } = await import("node:fs/promises")
        await writeFile(options.destPath, PNG)
        return { bytes: PNG.length, mime: "image/png" }
      },
    })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id).status).toBe("done")
    expect(seen).toEqual(["Bearer sk-or-test-key-0123456789", null])
  })

  it("keeps the files that were stored when a later output fails, and says what went wrong", async () => {
    let n = 0
    const r = rig({
      submit: async () => done({ files: [{ kind: "url", url: "https://cdn.test/1.png" }, { kind: "url", url: "https://cdn.test/2.png" }] }),
      download: async (_url, options) => {
        n += 1
        if (n === 2) throw new StudioFailure("too-large", "The output is larger than Studio stores")
        const { writeFile } = await import("node:fs/promises")
        await writeFile(options.destPath, PNG)
        return { bytes: PNG.length, mime: "image/png" }
      },
    })
    const id = r.run({ params: { aspectRatio: null, resolution: null, duration: null, count: 2, audio: null, seed: null } })
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "done", error: { code: "too-large" } })
    expect(r.row(id).outputs).toHaveLength(1)
    expect(env.assets.list({ kind: STUDIO_IMAGE_KIND }).filter((a) => a.deletedAt === null)).toHaveLength(1)
  })

  it("retries a download that fails passingly, then stores the file", async () => {
    let n = 0
    const r = rig({
      submit: async () => done({ files: [{ kind: "url", url: "https://cdn.test/1.png" }] }),
      download: async (_url, options) => {
        n += 1
        if (n <= 2) throw new StudioFailure("download-failed", "The output could not be downloaded (HTTP 503)")
        const { writeFile } = await import("node:fs/promises")
        await writeFile(options.destPath, PNG)
        return { bytes: PNG.length, mime: "image/png" }
      },
    })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id).status).toBe("done")
    expect(n).toBe(3)
  })

  it("stores no more files than were asked for", async () => {
    const r = rig({ submit: async () => done({ files: Array.from({ length: 6 }, (_, i) => ({ kind: "bytes" as const, bytes: PNG, i })) }) })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id).outputs).toHaveLength(1)
  })
})

describe("studio jobs: concurrency", () => {
  it("runs at most concurrentJobs at once and starts the next as one finishes", async () => {
    const gates: Array<() => void> = []
    let inFlight = 0
    let peak = 0
    const r = rig({
      submit: async () => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await new Promise<void>((resolve) => gates.push(resolve))
        inFlight -= 1
        return done()
      },
    })
    const ids = Array.from({ length: STUDIO_LIMITS.concurrentJobs + 2 }, () => r.run())
    await vi.waitFor(() => expect(gates).toHaveLength(STUDIO_LIMITS.concurrentJobs))
    expect(ids.map((id) => r.row(id).status)).toEqual(["running", "running", "running", "running", "queued", "queued"])
    gates.shift()!()
    await vi.waitFor(() => expect(gates).toHaveLength(STUDIO_LIMITS.concurrentJobs))
    expect(r.submit).toHaveBeenCalledTimes(STUDIO_LIMITS.concurrentJobs + 1)
    // A finished job starts the next one a moment later: keep opening gates until every job is done.
    await vi.waitFor(() => {
      while (gates.length) gates.shift()!()
      expect(ids.map((id) => r.row(id).status)).toEqual(Array(6).fill("done"))
    }, { timeout: 4000, interval: 5 })
    await Promise.all(ids.map((id) => r.finished(id)))
    expect(peak).toBe(STUDIO_LIMITS.concurrentJobs)
    expect(ids.map((id) => r.row(id).status)).toEqual(Array(6).fill("done"))
  })
})

describe("studio jobs: asynchronous providers", () => {
  const video = videoModel()
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom"), Buffer.alloc(40)])
  const videoDownload = async (_url: string, options: { destPath: string }) => {
    const { writeFile } = await import("node:fs/promises")
    await writeFile(options.destPath, mp4)
    return { bytes: mp4.length, mime: "video/mp4" }
  }
  const pending = async (): Promise<StudioSubmitResult> => ({ state: "pending", ref: { id: "job-1" } })

  it("keeps the provider reference, polls every ten seconds for a video and stores the finished file", async () => {
    const script: StudioPollResult[] = [{ state: "running", progress: 0.2 }, { state: "running", progress: 0.2 }, { state: "running", progress: 0.7 }, { state: "done", files: [{ kind: "url", url: "https://cdn.test/v.mp4" }], costUsd: 0.8 }]
    const r = rig({ model: video, submit: pending, poll: async () => script.shift()!, download: videoDownload })
    const updates = vi.spyOn(env.store, "update")
    const id = r.run({ params: { aspectRatio: null, resolution: null, duration: 8, count: 1, audio: null, seed: null } })
    await r.finished(id)
    // The reference is saved the moment the provider answers; progress is written when it changes, not on every poll.
    expect(updates.mock.calls.filter(([, patch]) => patch.ref !== undefined && patch.ref !== null)).toHaveLength(1)
    expect(updates.mock.calls.map(([, patch]) => patch.progress).filter((p) => p !== undefined && p !== null && p !== 1)).toEqual([0.2, 0.7])
    const g = r.row(id)
    expect(g).toMatchObject({ status: "done", costUsd: 0.8, costEstimated: false, progress: 1 })
    expect(g.outputs[0]).toMatchObject({ mime: "video/mp4", width: 1280, height: 720, durationSec: 4 })
    expect(env.assets.get(g.outputs[0]!.assetId)).toMatchObject({ kind: STUDIO_VIDEO_KIND, ownerType: STUDIO_OWNER })
    expect(r.sleeps).toEqual([POLL_INTERVAL_MS.video, POLL_INTERVAL_MS.video, POLL_INTERVAL_MS.video, POLL_INTERVAL_MS.video])
    expect(r.submit).toHaveBeenCalledTimes(1)
    expect(env.store.get(id)!.ref).toBeNull()
  })

  it("estimates a video's cost from price and duration when the provider gives none", async () => {
    const r = rig({ model: video, submit: pending, poll: async () => ({ state: "done", files: [{ kind: "url", url: "https://cdn.test/v.mp4" }] }), download: videoDownload })
    const id = r.run({ params: { aspectRatio: null, resolution: null, duration: 8, count: 1, audio: null, seed: null } })
    await r.finished(id)
    expect(r.row(id).costUsd).toBeCloseTo(0.8)
    expect(r.row(id).costEstimated).toBe(true)
  })

  it("polls images every three seconds", async () => {
    const r = rig({ submit: pending, poll: vi.fn().mockResolvedValueOnce({ state: "running" }).mockResolvedValueOnce({ state: "done", files: [pngFile] }) })
    const id = r.run()
    await r.finished(id)
    expect(r.sleeps).toEqual([POLL_INTERVAL_MS.image, POLL_INTERVAL_MS.image])
  })

  it("rides out transient poll failures, waiting out Retry-After, and gives up once the outage outlasts the job", async () => {
    const flaky = vi.fn()
      .mockRejectedValueOnce(new StudioFailure("rate-limited", "slow", 20_000))
      .mockRejectedValueOnce(new StudioFailure("unreachable", "net"))
      .mockResolvedValueOnce({ state: "running" })
      .mockResolvedValueOnce({ state: "done", files: [pngFile] })
    const ok = rig({ submit: pending, poll: flaky })
    const okId = ok.run()
    await ok.finished(okId)
    expect(ok.row(okId).status).toBe("done")
    expect(ok.sleeps.slice(0, 3)).toEqual([POLL_INTERVAL_MS.image, 20_000, 12_000])
    env.cleanup()

    const down = rig({ submit: pending, poll: async () => { throw new StudioFailure("provider-error", "502") } })
    const downId = down.run()
    await down.finished(downId)
    expect(down.row(downId)).toMatchObject({ status: "failed" })
    expect(down.poll.mock.calls.length).toBeGreaterThan(10)
    expect(down.cancel).toHaveBeenCalledTimes(1)
  })

  it("does not retry a poll that the provider refused (a bad key, say)", async () => {
    const r = rig({ submit: pending, poll: async () => { throw new StudioFailure("unauthorized", "no") } })
    const id = r.run()
    await r.finished(id)
    expect(r.poll).toHaveBeenCalledTimes(1)
    expect(r.row(id)).toMatchObject({ status: "failed", error: { code: "unauthorized" } })
  })

  it("stores a failure the provider reports, and turns its own «canceled» into a canceled job", async () => {
    const failed = rig({ submit: pending, poll: async () => ({ state: "failed", error: { code: "moderation", message: "blocked" } }) })
    const failedId = failed.run()
    await failed.finished(failedId)
    expect(failed.row(failedId)).toMatchObject({ status: "failed", error: { code: "moderation", message: "blocked" } })
    env.cleanup()
    const canceled = rig({ submit: pending, poll: async () => ({ state: "failed", error: { code: "canceled", message: null } }) })
    const canceledId = canceled.run()
    await canceled.finished(canceledId)
    expect(canceled.row(canceledId)).toMatchObject({ status: "canceled", error: null })
  })

  it("times out a job that runs too long, asking the provider to stop it", async () => {
    const r = rig({
      submit: pending,
      poll: async () => { env.advance(JOB_TIMEOUT_MS.image / 2 + 1); return { state: "running" } },
    })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "failed", error: { code: "timeout" } })
    expect(r.cancel).toHaveBeenCalledWith(expect.any(String), { id: "job-1" })
  })
})

describe("studio jobs: cancel", () => {
  it("drops a queued job without ever calling the provider", async () => {
    const gates: Array<() => void> = []
    const r = rig({ submit: async () => { await new Promise<void>((resolve) => gates.push(resolve)); return done() } })
    const running = Array.from({ length: STUDIO_LIMITS.concurrentJobs }, () => r.run())
    const waiting = r.run()
    await vi.waitFor(() => expect(gates).toHaveLength(STUDIO_LIMITS.concurrentJobs))
    await r.jobs.cancel(waiting)
    expect(r.row(waiting)).toMatchObject({ status: "canceled", error: null })
    gates.forEach((open) => open())
    await Promise.all(running.map((id) => r.finished(id)))
    expect(r.submit).toHaveBeenCalledTimes(STUDIO_LIMITS.concurrentJobs)
    expect(r.row(waiting).status).toBe("canceled")
  })

  it("asks the provider to cancel a running job, then ends it canceled", async () => {
    const r = rig({ submit: async () => ({ state: "pending", ref: { id: "job-9" } }), poll: async () => ({ state: "running" }) })
    const id = r.run()
    await vi.waitFor(() => expect(env.store.get(id)!.ref).toEqual({ id: "job-9" }))
    await r.jobs.cancel(id)
    expect(r.cancel).toHaveBeenCalledWith(expect.any(String), { id: "job-9" })
    expect(r.row(id)).toMatchObject({ status: "canceled", error: null })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(r.row(id).status).toBe("canceled")
  })

  it("cancels a job whose request is still in flight: its late result is discarded, and a late job reference is canceled", async () => {
    let release!: (value: StudioSubmitResult) => void
    const r = rig({ submit: () => new Promise<StudioSubmitResult>((resolve) => { release = resolve }) })
    const id = r.run()
    await vi.waitFor(() => expect(r.submit).toHaveBeenCalled())
    await r.jobs.cancel(id)
    release(done())
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(r.row(id)).toMatchObject({ status: "canceled", outputs: [] })
    expect(env.assets.list({ kind: STUDIO_IMAGE_KIND })).toEqual([])
    env.cleanup()

    const late = rig({ submit: () => new Promise<StudioSubmitResult>((resolve) => { release = resolve }) })
    const lateId = late.run()
    await vi.waitFor(() => expect(late.submit).toHaveBeenCalled())
    await late.jobs.cancel(lateId)
    release({ state: "pending", ref: { id: "late-1" } })
    await vi.waitFor(() => expect(late.cancel).toHaveBeenCalledWith(expect.any(String), { id: "late-1" }))
    expect(late.row(lateId).status).toBe("canceled")
  })

  it("does not store a result that arrives while a cancel is downloading", async () => {
    let finishDownload!: () => void
    const r = rig({
      submit: async () => done({ files: [{ kind: "url", url: "https://cdn.test/1.png" }] }),
      download: async (_url, options) => {
        await new Promise<void>((resolve) => { finishDownload = resolve })
        const { writeFile } = await import("node:fs/promises")
        await writeFile(options.destPath, PNG)
        return { bytes: PNG.length, mime: "image/png" }
      },
    })
    const id = r.run()
    await vi.waitFor(() => expect(finishDownload).toBeTypeOf("function"))
    await r.jobs.cancel(id)
    finishDownload()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(r.row(id)).toMatchObject({ status: "canceled", outputs: [] })
    expect(env.assets.list({ kind: STUDIO_IMAGE_KIND }).filter((a) => a.deletedAt === null)).toEqual([])
  })
})

describe("studio jobs: cancel before the request", () => {
  it("never submits a job canceled while its key was being resolved", async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const keys = keysWith()
    const resolve = keys.resolve.bind(keys)
    keys.resolve = async (provider) => { await gate; return resolve(provider) }
    const r = rig({ keys })
    const id = r.run()
    await r.jobs.cancel(id)
    release()
    await new Promise((done) => setTimeout(done, 20))
    expect(r.submit).not.toHaveBeenCalled()
    expect(r.row(id).status).toBe("canceled")
  })
})

describe("studio jobs: restart", () => {
  it("resumes a running job that has a provider reference, without submitting again", async () => {
    const r = rig({ poll: async () => ({ state: "done", files: [pngFile] }) })
    const row = newRow()
    env.store.insert(row)
    env.store.update(row.id, { status: "running", startedAt: env.now(), ref: { id: "job-7" } })
    r.jobs.start()
    await r.finished(row.id)
    expect(r.row(row.id)).toMatchObject({ status: "done" })
    expect(r.poll).toHaveBeenCalledWith(expect.any(String), { id: "job-7" })
    expect(r.submit).not.toHaveBeenCalled()
    // The model is looked up for the estimate even though nothing was submitted.
    expect(r.row(row.id).costUsd).toBe(0.04)
  })

  it("fails a job that was mid-request as interrupted, saying money may have been spent", async () => {
    const r = rig()
    const row = newRow()
    env.store.insert(row)
    env.store.update(row.id, { status: "running", startedAt: env.now() })
    r.jobs.start()
    expect(r.row(row.id)).toMatchObject({ status: "failed", error: { code: "interrupted", message: INTERRUPTED_MESSAGE } })
    expect(INTERRUPTED_MESSAGE).toMatch(/charged/)
    expect(r.submit).not.toHaveBeenCalled()
    expect(r.poll).not.toHaveBeenCalled()
  })

  it("queues what had not started, oldest first, and does not touch finished jobs", async () => {
    const order: string[] = []
    const r = rig({ submit: async (_key, _model, request) => { order.push(request.prompt); return done() } })
    const first = newRow({ prompt: "first", createdAt: 10 })
    const second = newRow({ prompt: "second", createdAt: 20 })
    const old = newRow({ prompt: "old", createdAt: 5 })
    for (const row of [second, first, old]) env.store.insert(row)
    env.store.update(old.id, { status: "done" })
    r.jobs.start()
    await Promise.all([first.id, second.id].map((id) => r.finished(id)))
    expect(order).toEqual(["first", "second"])
    expect(r.row(old.id).status).toBe("done")
  })

  it("stops polling on shutdown but leaves the row running for the next boot", async () => {
    const r = rig({ submit: async () => ({ state: "pending", ref: { id: "job-3" } }), poll: async () => ({ state: "running" }) })
    const id = r.run()
    await vi.waitFor(() => expect(env.store.get(id)!.ref).toEqual({ id: "job-3" }))
    r.jobs.stop()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(r.row(id)).toMatchObject({ status: "running" })
    expect(env.store.get(id)!.ref).toEqual({ id: "job-3" })
  })
})
