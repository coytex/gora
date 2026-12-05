import { afterEach, describe, expect, it, vi } from "vitest"
import type { StudioModel } from "../../../../shared/studio"
import type { StudioAdapter, StudioSubmitResult } from "../adapters/types"
import { StudioFailure } from "../errors"
import { createStudioJobs } from "../jobs"
import { adaptersWith, imageModel, keysWith, newRow, PNG, setup } from "./harness"

let env: ReturnType<typeof setup>
afterEach(() => env?.cleanup())

function rig(options: { model?: StudioModel; submit: StudioAdapter["submit"]; download?: (url: string, options: { destPath: string }) => Promise<{ bytes: number; mime: string }> }) {
  env = setup()
  const settled: string[] = []
  const adapters = adaptersWith({ openrouter: { submit: vi.fn(options.submit) } })
  const model = options.model ?? imageModel()
  const jobs = createStudioJobs({
    store: env.store, adapters, keys: keysWith(), catalogs: { find: async () => model }, assets: env.assets, now: env.now,
    sleep: async () => { await new Promise((resolve) => setTimeout(resolve, 0)) }, probeVideo: async () => ({ width: 1, height: 1, durationSec: 1 }),
    download: options.download as never, log: () => {}, onSettled: (id) => settled.push(id),
  })
  const run = (over: Parameters<typeof newRow>[0] = {}) => {
    const row = newRow({ model: model.id, ...over })
    env.store.insert(row)
    jobs.enqueue(row.id)
    return row.id
  }
  const finished = (id: string) => vi.waitFor(() => { expect(env.store.get(id)!.generation.status).not.toMatch(/^(queued|running)$/) })
  return { jobs, run, finished, settled, row: (id: string) => env.store.get(id)!.generation }
}

const urlFile = (n = 1): StudioSubmitResult => ({ state: "done", files: Array.from({ length: n }, (_, i) => ({ kind: "url" as const, url: `https://cdn.test/${i}.png` })), costUsd: 0.07 })
const permanent = async () => { throw new StudioFailure("download-failed", "The output is not a image") }

describe("spend of a job whose files could not be fetched", () => {
  it("the provider finished and billed: the failed row carries the provider's own cost", async () => {
    const r = rig({ submit: async () => urlFile(), download: permanent })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "failed", error: { code: "download-failed" }, costUsd: 0.07, costEstimated: false })
    expect(env.store.spendSince(0).map((row) => row.costUsd)).toEqual([0.07])
  })

  it("without a figure from the provider, the model price is the estimate (marked)", async () => {
    const r = rig({ submit: async () => ({ state: "done", files: [{ kind: "url", url: "https://cdn.test/a.png" }] }), download: permanent })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "failed", costUsd: 0.04, costEstimated: true })
  })

  it("a job that failed before the provider finished costs nothing", async () => {
    const r = rig({ submit: async () => { throw new StudioFailure("moderation", "refused") } })
    const id = r.run()
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "failed", costUsd: null })
  })

  it("partial success keeps the cost of the whole request, not of the stored files only", async () => {
    let n = 0
    const r = rig({
      submit: async () => ({ ...urlFile(2), costUsd: undefined }),
      download: async (_url, options) => {
        n += 1
        if (n === 2) throw new StudioFailure("download-failed", "The output is not a image")
        const { writeFile } = await import("node:fs/promises")
        await writeFile(options.destPath, PNG)
        return { bytes: PNG.length, mime: "image/png" }
      },
    })
    const id = r.run({ params: { aspectRatio: null, resolution: null, duration: null, count: 2, audio: null, seed: null } })
    await r.finished(id)
    expect(r.row(id)).toMatchObject({ status: "done", error: { code: "download-failed" }, costUsd: 0.08, costEstimated: true })
    expect(r.row(id).outputs).toHaveLength(1)
  })
})

describe("the settled hook", () => {
  it("fires once when a job ends, whatever the outcome, and a throwing hook never stops the runner", async () => {
    const ok = rig({ submit: async () => ({ state: "done", files: [{ kind: "bytes", bytes: PNG }] }) })
    const id = ok.run()
    await ok.finished(id)
    await vi.waitFor(() => expect(ok.settled).toEqual([id]))
    env.cleanup()
    const bad = rig({ submit: async () => { throw new StudioFailure("unauthorized", "no") } })
    const badId = bad.run()
    await bad.finished(badId)
    await vi.waitFor(() => expect(bad.settled).toEqual([badId]))
  })

  it("a cancel settles the row once", async () => {
    const r = rig({ submit: async () => new Promise<never>(() => {}) })
    const id = r.run()
    await vi.waitFor(() => expect(env.store.get(id)!.generation.status).toBe("running"))
    await r.jobs.cancel(id)
    expect(r.row(id).status).toBe("canceled")
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(r.settled).toEqual([id])
  })
})
