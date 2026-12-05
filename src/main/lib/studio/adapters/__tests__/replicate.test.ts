import { describe, expect, it } from "vitest"
import { StudioFailure } from "../../errors"
import { createReplicateAdapter } from "../replicate"
import { KEY, mockFetch, PNG_BYTES } from "./fetch-mock"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const schema = (props: Record<string, unknown>, required: string[] = ["prompt"], extra: Record<string, unknown> = {}) => ({
  id: "ver1234567890",
  openapi_schema: { components: { schemas: { Input: { properties: props, required }, aspect_ratio: { type: "string", enum: ["1:1", "16:9", "match_input_image"] }, ...extra } } },
})
const model = (owner: string, name: string, latest_version: unknown, extra: Record<string, unknown> = {}) => ({ owner, name, description: `${name} desc`, latest_version, ...extra })

const flux = model("black-forest-labs", "flux-schnell", schema({
  prompt: { type: "string" }, aspect_ratio: { allOf: [{ $ref: "#/components/schemas/aspect_ratio" }] }, num_outputs: { type: "integer", minimum: 1, maximum: 4 }, seed: { type: "integer" },
}), { is_official: true })
const community = model("someone", "sdxl-ish", schema({ prompt: { type: "string" } }))
const editor = model("acme", "image-editor", schema({ prompt: { type: "string" }, input_images: { type: "array", items: { type: "string" }, maxItems: 5 } }, ["prompt", "input_images"]))
const noSchemaEditor = model("acme", "mystery-editor", null)
const video = model("kwaivgi", "kling-v3", schema({ prompt: { type: "string" }, duration: { type: "integer", enum: [5, 10] }, start_image: { type: "string" }, generate_audio: { type: "boolean" } }), { is_official: true })

describe("Replicate adapter", () => {
  it("builds the catalog from collections, tolerating one that does not exist", async () => {
    const { fetch, calls } = mockFetch(({ url }) => {
      if (url.endsWith("/collections/text-to-image")) return { json: { models: [flux, community] } }
      if (url.endsWith("/collections/image-editing")) return { json: { models: [editor, noSchemaEditor] } }
      return { status: 404, json: { detail: "Not found" } }
    })
    const models = await createReplicateAdapter({ fetch }).listModels(KEY, "image")
    expect(calls.every((c) => c.headers.authorization === `Bearer ${KEY}`)).toBe(true)
    expect(models.map((m) => m.id)).toEqual(["black-forest-labs/flux-schnell", "someone/sdxl-ish", "acme/image-editor"])
    expect(models[0]).toMatchObject({ provider: "replicate", aspectRatios: ["1:1", "16:9"], maxCount: 4, imageInput: "none", price: null, description: "flux-schnell desc" })
    expect(models[2]).toMatchObject({ imageInput: "required", maxInputImages: 5 })
  })

  it("lists video models with durations, first frame and sound; an image-to-video collection that is missing is skipped", async () => {
    const { fetch } = mockFetch(({ url }) => (url.endsWith("/collections/text-to-video") ? { json: { models: [video] } } : { status: 404, json: {} }))
    const [m] = await createReplicateAdapter({ fetch }).listModels(KEY, "video")
    expect(m).toMatchObject({ kind: "video", durations: [5, 10], audio: true, imageInput: "optional", maxInputImages: 1, maxCount: 1 })
  })

  it("gives the provider's error when every collection fails", async () => {
    const { fetch } = mockFetch(() => ({ status: 401, json: { detail: "Invalid token" } }))
    await expect(createReplicateAdapter({ fetch }).listModels(KEY, "image")).rejects.toMatchObject({ code: "unauthorized" })
  })

  it("tests the key against /account", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { type: "user", username: "x" } }))
    await createReplicateAdapter({ fetch }).test(KEY)
    expect(calls[0]).toMatchObject({ url: "https://api.replicate.com/v1/account", headers: { authorization: `Bearer ${KEY}` } })
  })

  async function adapterWithCatalog(answerJobs: (url: string) => { status?: number; json?: unknown }) {
    const jobs = mockFetch(({ url }) => answerJobs(url))
    const adapter = createReplicateAdapter({
      fetch: (...args) => {
        const url = String(args[0])
        if (url.includes("/collections/")) return Promise.resolve(Response.json({ models: url.endsWith("text-to-image") ? [flux, community, editor] : url.endsWith("text-to-video") ? [video] : [] }))
        return jobs.fetch(...args)
      },
    })
    const images = await adapter.listModels(KEY, "image")
    const videos = await adapter.listModels(KEY, "video")
    return { adapter, jobs, images, videos }
  }

  it("creates a prediction on an official model by name, with only the fields the schema has, and a cut-off", async () => {
    const { adapter, jobs, images } = await adapterWithCatalog(() => ({ status: 201, json: { id: "pred-1", status: "starting" } }))
    const result = await adapter.submit(KEY, images[0]!, req({ prompt: "a fox", aspectRatio: "16:9", count: 3, seed: 9, resolution: "4K", duration: 5 }), inputs(), NEVER_ABORTED)
    expect(result).toEqual({ state: "pending", ref: { id: "pred-1" } })
    expect(jobs.calls[0]).toMatchObject({ url: "https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions", method: "POST", headers: { authorization: `Bearer ${KEY}`, "cancel-after": "10m", "content-type": "application/json" } })
    expect(jobs.calls[0]!.body).toEqual({ input: { prompt: "a fox", aspect_ratio: "16:9", num_outputs: 3, seed: 9 } })
  })

  it("creates a prediction on a community model by its version, and sends pictures as data URLs", async () => {
    const { adapter, jobs, images, videos } = await adapterWithCatalog(() => ({ status: 201, json: { id: "pred-2" } }))
    await adapter.submit(KEY, images[1]!, req({ prompt: "x", count: 1 }), inputs(), NEVER_ABORTED)
    expect(jobs.calls[0]).toMatchObject({ url: "https://api.replicate.com/v1/predictions" })
    expect(jobs.calls[0]!.body).toEqual({ version: "ver1234567890", input: { prompt: "x" } })
    await adapter.submit(KEY, images[2]!, req({ prompt: "edit", count: 1 }), inputs([{ mime: "image/png", bytes: PNG_BYTES }]), NEVER_ABORTED)
    expect((jobs.calls[1]!.body as { input: unknown }).input).toEqual({ prompt: "edit", input_images: [`data:image/png;base64,${PNG_BYTES.toString("base64")}`] })
    await adapter.submit(KEY, videos[0]!, req({ prompt: "v", duration: 10, audio: true, count: 1 }), inputs([{ mime: "image/png", bytes: PNG_BYTES }]), NEVER_ABORTED)
    expect(jobs.calls[2]!.headers["cancel-after"]).toBe("40m")
    expect((jobs.calls[2]!.body as { input: unknown }).input).toEqual({ prompt: "v", duration: 10, generate_audio: true, start_image: `data:image/png;base64,${PNG_BYTES.toString("base64")}` })
  })

  it("polls a prediction to success with one URL or a list of them", async () => {
    const answers = [
      { json: { id: "p", status: "starting" } },
      { json: { id: "p", status: "processing" } },
      { json: { id: "p", status: "succeeded", output: "https://replicate.delivery/a.png" } },
      { json: { id: "p", status: "succeeded", output: ["https://replicate.delivery/1.png", "https://replicate.delivery/2.png"] } },
    ]
    const { fetch, calls } = mockFetch(() => answers.shift()!)
    const adapter = createReplicateAdapter({ fetch })
    expect(await adapter.poll(KEY, { id: "p" })).toEqual({ state: "running", progress: null })
    expect(await adapter.poll(KEY, { id: "p" })).toEqual({ state: "running", progress: null })
    expect(await adapter.poll(KEY, { id: "p" })).toEqual({ state: "done", files: [{ kind: "url", url: "https://replicate.delivery/a.png" }], costUsd: null })
    const list = await adapter.poll(KEY, { id: "p" })
    expect(list.state === "done" && list.files).toHaveLength(2)
    expect(calls[0]).toMatchObject({ url: "https://api.replicate.com/v1/predictions/p", headers: { authorization: `Bearer ${KEY}` } })
  })

  it("reports failed, canceled and already-deleted predictions", async () => {
    const poll = (json: unknown) => createReplicateAdapter({ fetch: mockFetch(() => ({ json })).fetch }).poll(KEY, { id: "p" })
    expect(await poll({ status: "failed", error: "NSFW content detected" })).toMatchObject({ state: "failed", error: { code: "moderation" } })
    expect(await poll({ status: "failed", error: "CUDA out of memory" })).toMatchObject({ state: "failed", error: { code: "provider-error", message: "CUDA out of memory" } })
    expect(await poll({ status: "canceled" })).toMatchObject({ state: "failed", error: { code: "canceled" } })
    expect(await poll({ status: "succeeded", output: null, data_removed: true })).toMatchObject({ state: "failed", error: { code: "provider-error" } })
  })

  it("cancels by POST and hands the token only to Replicate's own hosts", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { status: "canceled" } }))
    const adapter = createReplicateAdapter({ fetch })
    await adapter.cancel!(KEY, { id: "p" })
    expect(calls[0]).toMatchObject({ url: "https://api.replicate.com/v1/predictions/p/cancel", method: "POST" })
    const auth = adapter.downloadAuthorization!
    expect(auth(KEY, new URL("https://replicate.delivery/yhqm/a.png"))).toBe(`Bearer ${KEY}`)
    expect(auth(KEY, new URL("https://pbxt.replicate.delivery/a.png"))).toBe(`Bearer ${KEY}`)
    expect(auth(KEY, new URL("https://replicate.delivery.evil.test/a.png"))).toBeNull()
    expect(auth(KEY, new URL("https://cdn.example.com/a.png"))).toBeNull()
  })

  it("maps errors, redacting the token", async () => {
    const fail = async (status: number, json: unknown) => (await createReplicateAdapter({ fetch: mockFetch(() => ({ status, json })).fetch }).test(KEY).catch((e) => e)) as StudioFailure
    expect((await fail(401, { detail: "Invalid token" })).code).toBe("unauthorized")
    expect((await fail(402, { detail: "Insufficient credit" })).code).toBe("insufficient-credits")
    expect((await fail(429, { detail: "Request was throttled" })).code).toBe("rate-limited")
    expect((await fail(422, { detail: "Invalid version or not permitted" })).code).toBe("bad-request")
    const leaked = await fail(422, { detail: `token ${KEY} not allowed` })
    expect(leaked.message).not.toContain(KEY)
  })
})
