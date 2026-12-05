import { describe, expect, it } from "vitest"
import { StudioFailure } from "../../errors"
import { createFalAdapter } from "../fal"
import { KEY, mockFetch, PNG_BYTES } from "./fetch-mock"
import { withStudioModelDefaults } from "../../../../../shared/studio"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const SIZES = ["square_hd", "square", "portrait_4_3", "portrait_16_9", "landscape_4_3", "landscape_16_9"]

/** A listing entry the way `expand=openapi-3.0` returns it: the model plus the OpenAPI document of its endpoint. */
const entry = (endpoint: string, display: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  endpoint_id: endpoint,
  metadata: { display_name: display, description: `${display} model`, status: "active", ...extra },
  openapi: {
    paths: {
      [`/${endpoint}`]: { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Input" } } } } } },
      [`/${endpoint}/requests/{request_id}/status`]: { get: {} },
    },
    components: { schemas: { Input: input, ImageSize: { type: "object" } } },
  },
})

const flux = entry("fal-ai/flux/dev", "FLUX.1 [dev]", {
  properties: {
    prompt: { type: "string" },
    image_size: { anyOf: [{ $ref: "#/components/schemas/ImageSize" }, { type: "string", enum: SIZES }] },
    num_images: { type: "integer", minimum: 1, maximum: 4 },
    seed: { type: "integer" },
  },
  required: ["prompt"],
})
const editor = entry("fal-ai/edit/pro", "Editor", { properties: { prompt: { type: "string" }, image_urls: { type: "array", maxItems: 3, items: { type: "string" } } }, required: ["prompt", "image_urls"] })
const upscaler = entry("fal-ai/upscale", "Upscaler", { properties: { image_url: { type: "string" } }, required: ["image_url"] })
const needsMask = entry("fal-ai/inpaint", "Inpaint", { properties: { prompt: { type: "string" }, image_url: { type: "string" }, mask_url: { type: "string" } }, required: ["prompt", "image_url", "mask_url"] })
const video = entry("fal-ai/kling-video/v2.5/pro/text-to-video", "Kling 2.5", {
  properties: { prompt: { type: "string" }, duration: { type: "string", enum: ["5", "10"] }, aspect_ratio: { type: "string", enum: ["16:9", "9:16", "1:1"] }, resolution: { enum: ["720p", "1080p"] }, generate_audio: { type: "boolean" } },
  required: ["prompt"],
})
const i2v = entry("fal-ai/wan/i2v", "Wan i2v", { properties: { prompt: { type: "string" }, image_url: { type: "string" }, duration: { type: "integer", minimum: 3, maximum: 6 } }, required: ["prompt", "image_url"] })

/** Answers each category's listing and the pricing call. */
function catalogFetch() {
  return mockFetch(({ url }) => {
    if (url.includes("/models/pricing")) return { json: { prices: [{ endpoint_id: "fal-ai/flux/dev", unit_price: 0.025, unit: "image", currency: "USD" }, { endpoint_id: "fal-ai/kling-video/v2.5/pro/text-to-video", unit_price: 0.07, unit: "second", currency: "USD" }, { endpoint_id: "fal-ai/edit/pro", unit_price: 1, unit: "image", currency: "EUR" }] } }
    if (url.includes("category=text-to-image")) return { json: { models: [flux, entry("fal-ai/old", "Old", { properties: { prompt: { type: "string" } } }, { status: "deprecated" })], has_more: false } }
    if (url.includes("category=image-to-image")) return { json: { models: [editor, upscaler, needsMask], has_more: false } }
    if (url.includes("category=text-to-video")) return { json: { models: [video], has_more: false } }
    if (url.includes("category=image-to-video")) return { json: { models: [i2v], has_more: false } }
    return { status: 404, json: {} }
  })
}

describe("fal adapter catalog", () => {
  it("lists both image categories with the schema's capabilities and drops models it cannot drive", async () => {
    const { fetch, calls } = catalogFetch()
    const models = await createFalAdapter({ fetch }).listModels(KEY, "image")
    expect(calls.map((c) => c.url).filter((u) => u.includes("/models?")).map((u) => /category=([\w-]+)/.exec(u)![1])).toEqual(["text-to-image", "image-to-image"])
    expect(calls.every((c) => c.headers.authorization === `Key ${KEY}`)).toBe(true)
    expect(calls[0]!.url).toContain("expand=openapi-3.0")
    expect(models.map((m) => m.id)).toEqual(["fal-ai/flux/dev", "fal-ai/edit/pro"])
    expect(models[0]).toMatchObject({
      provider: "fal", label: "FLUX.1 [dev]", imageInput: "none", maxCount: 4, price: { unit: "image", usd: 0.025 },
      aspectRatios: ["1:1", "3:4", "9:16", "4:3", "16:9"],
    })
    // An image-to-image model that needs its pictures says so; a price in another currency is not shown.
    expect(models[1]).toMatchObject({ imageInput: "required", maxInputImages: 3, price: null })
  })

  it("maps video models: durations from an enum or a range, sound, resolutions, per-second price", async () => {
    const { fetch } = catalogFetch()
    const models = await createFalAdapter({ fetch }).listModels(KEY, "video")
    expect(models.map((m) => m.id)).toEqual(["fal-ai/kling-video/v2.5/pro/text-to-video", "fal-ai/wan/i2v"])
    expect(models[0]).toMatchObject({ kind: "video", durations: [5, 10], audio: true, resolutions: ["720p", "1080p"], aspectRatios: ["16:9", "9:16", "1:1"], maxCount: 1, price: { unit: "second", usd: 0.07 }, imageInput: "none" })
    expect(models[1]).toMatchObject({ imageInput: "required", durations: [3, 4, 5, 6], maxInputImages: 1 })
  })

  it("follows the listing's cursor, and keeps models when the pricing call fails", async () => {
    let page = 0
    const { fetch, calls } = mockFetch(({ url }) => {
      if (url.includes("/models/pricing")) return { status: 500, json: {} }
      if (url.includes("category=text-to-image")) { page += 1; return { json: { models: [page === 1 ? flux : entry("fal-ai/two", "Two", { properties: { prompt: { type: "string" } }, required: ["prompt"] })], has_more: page === 1, next_cursor: "abc" } } }
      return { json: { models: [], has_more: false } }
    })
    const models = await createFalAdapter({ fetch }).listModels(KEY, "image")
    expect(models.map((m) => m.id)).toEqual(["fal-ai/flux/dev", "fal-ai/two"])
    expect(models.every((m) => m.price === null)).toBe(true)
    expect(calls.some((c) => c.url.includes("cursor=abc"))).toBe(true)
  })
})

describe("fal adapter jobs", () => {
  const submitQueue = (extra: Record<string, unknown> = {}) => ({
    json: {
      request_id: "req-1",
      status_url: "https://queue.fal.run/fal-ai/flux/requests/req-1/status",
      response_url: "https://queue.fal.run/fal-ai/flux/requests/req-1",
      cancel_url: "https://queue.fal.run/fal-ai/flux/requests/req-1/cancel",
      ...extra,
    },
  })

  it("fills the input from what the model's schema has and keeps the returned URLs as the job reference", async () => {
    const catalog = catalogFetch()
    const adapter = createFalAdapter({ fetch: (...args) => (String(args[0]).includes("queue.fal.run") ? queue.fetch(...args) : catalog.fetch(...args)) })
    const queue = mockFetch(() => submitQueue())
    const [model] = await adapter.listModels(KEY, "image")
    const result = await adapter.submit(KEY, model!, req({ prompt: "a fox", aspectRatio: "16:9", count: 2, seed: 5, resolution: "4K", duration: 9 }), inputs(), NEVER_ABORTED)
    expect(queue.calls[0]).toMatchObject({ url: "https://queue.fal.run/fal-ai/flux/dev", method: "POST", headers: { authorization: `Key ${KEY}` } })
    // Fields the model does not have (resolution, duration) are not sent.
    expect(queue.calls[0]!.body).toEqual({ prompt: "a fox", image_size: "landscape_16_9", num_images: 2, seed: 5 })
    expect(result).toEqual({ state: "pending", ref: { requestId: "req-1", statusUrl: "https://queue.fal.run/fal-ai/flux/requests/req-1/status", resultUrl: "https://queue.fal.run/fal-ai/flux/requests/req-1", cancelUrl: "https://queue.fal.run/fal-ai/flux/requests/req-1/cancel" } })
  })

  it("sends reference pictures as data URLs in the field the schema names, and a duration spelled as the schema does", async () => {
    const catalog = catalogFetch()
    const queue = mockFetch(() => submitQueue())
    const adapter = createFalAdapter({ fetch: (...args) => (String(args[0]).includes("queue.fal.run") ? queue.fetch(...args) : catalog.fetch(...args)) })
    const images = await adapter.listModels(KEY, "image")
    await adapter.submit(KEY, images.find((m) => m.id === "fal-ai/edit/pro")!, req({ prompt: "edit", count: 1 }), inputs([{ mime: "image/png", bytes: PNG_BYTES }]), NEVER_ABORTED)
    expect(queue.calls[0]!.body).toEqual({ prompt: "edit", image_urls: [`data:image/png;base64,${PNG_BYTES.toString("base64")}`] })
    const videos = await adapter.listModels(KEY, "video")
    await adapter.submit(KEY, videos[0]!, req({ prompt: "waves", duration: 10, aspectRatio: "9:16", resolution: "1080p", audio: false, count: 1 }), inputs(), NEVER_ABORTED)
    expect(queue.calls[1]!.body).toEqual({ prompt: "waves", duration: "10", aspect_ratio: "9:16", resolution: "1080p", generate_audio: false })
  })

  it("polls: queued and running stay running; a completed job's result gives the file URLs", async () => {
    const answers = [
      { json: { status: "IN_QUEUE", queue_position: 2 } },
      { json: { status: "IN_PROGRESS" } },
      { json: { status: "COMPLETED" } },
      { json: { images: [{ url: "https://v3.fal.media/files/a.png", content_type: "image/png" }, { url: "https://v3.fal.media/files/b.png" }], seed: 1 } },
    ]
    const { fetch, calls } = mockFetch(() => answers.shift()!)
    const adapter = createFalAdapter({ fetch })
    const ref = { requestId: "req-1", statusUrl: "https://queue.fal.run/m/requests/req-1/status", resultUrl: "https://queue.fal.run/m/requests/req-1" }
    expect(await adapter.poll(KEY, ref)).toEqual({ state: "running", progress: null })
    expect(await adapter.poll(KEY, ref)).toEqual({ state: "running", progress: null })
    expect(await adapter.poll(KEY, ref)).toEqual({ state: "done", files: [{ kind: "url", url: "https://v3.fal.media/files/a.png" }, { kind: "url", url: "https://v3.fal.media/files/b.png" }], costUsd: null })
    expect(calls.map((c) => c.url)).toEqual([ref.statusUrl, ref.statusUrl, ref.statusUrl, ref.resultUrl])
    expect(calls.every((c) => c.headers.authorization === `Key ${KEY}`)).toBe(true)
  })

  it("reads video results and the plain `image` / `video` result shapes", async () => {
    const { fetch } = mockFetch(({ url }) => (url.endsWith("/status") ? { json: { status: "COMPLETED" } } : { json: { video: { url: "https://v3.fal.media/files/v.mp4", content_type: "video/mp4", file_size: 10 } } }))
    const done = await createFalAdapter({ fetch }).poll(KEY, { requestId: "r", statusUrl: "https://queue.fal.run/m/requests/r/status", resultUrl: "https://queue.fal.run/m/requests/r" })
    expect(done).toMatchObject({ state: "done", files: [{ kind: "url", url: "https://v3.fal.media/files/v.mp4" }] })
  })

  it("treats a 4xx on the result as a failed job and lets a 5xx be retried by the runner", async () => {
    const ref = { requestId: "r", statusUrl: "https://queue.fal.run/m/requests/r/status", resultUrl: "https://queue.fal.run/m/requests/r" }
    const run = (status: number, json: unknown) => {
      const { fetch } = mockFetch(({ url }) => (url.endsWith("/status") ? { json: { status: "COMPLETED" } } : { status, json }))
      return createFalAdapter({ fetch }).poll(KEY, ref).catch((e) => e)
    }
    expect(await run(422, { detail: [{ msg: "prompt is too long", type: "value_error" }] })).toMatchObject({ state: "failed", error: { code: "bad-request", message: "prompt is too long" } })
    expect(await run(422, { detail: "The content could not be processed because it contains a policy violation" })).toMatchObject({ state: "failed", error: { code: "moderation" } })
    expect(((await run(500, { detail: "boom" })) as StudioFailure).code).toBe("provider-error")
  })

  it("refuses job addresses that are not on queue.fal.run, so the key cannot be sent elsewhere", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: {} }))
    const adapter = createFalAdapter({ fetch })
    const poll = adapter.poll(KEY, { requestId: "r", statusUrl: "https://evil.example.com/status", resultUrl: "https://queue.fal.run/m/requests/r" }).catch((e) => e)
    expect(((await poll) as StudioFailure).code).toBe("internal")
    const submit = createFalAdapter({ fetch: mockFetch(() => ({ json: { request_id: "x", status_url: "http://queue.fal.run/s", response_url: "https://queue.fal.run/r" } })).fetch })
    await expect(submit.submit(KEY, withStudioModelDefaults({ provider: "fal", id: "fal-ai/x", kind: "image", label: "x", description: null, imageInput: "none", maxInputImages: 0, aspectRatios: [], resolutions: [], durations: [], maxCount: 1, audio: false, price: null }), req({ prompt: "p", count: 1 }), inputs(), NEVER_ABORTED)).rejects.toMatchObject({ code: "internal" })
    expect(calls).toHaveLength(0)
  })

  it("cancels with PUT on the returned cancel URL", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { status: "CANCELLATION_REQUESTED" } }))
    await createFalAdapter({ fetch }).cancel!(KEY, { requestId: "r", cancelUrl: "https://queue.fal.run/m/requests/r/cancel" })
    expect(calls[0]).toMatchObject({ url: "https://queue.fal.run/m/requests/r/cancel", method: "PUT", headers: { authorization: `Key ${KEY}` } })
  })

  it("accepts a key the queue knows (404 for an unknown request) and rejects one it does not", async () => {
    const known = mockFetch(() => ({ status: 404, json: { detail: "Request not found" } }))
    await expect(createFalAdapter({ fetch: known.fetch }).test(KEY)).resolves.toBeUndefined()
    const bad = mockFetch(() => ({ status: 401, json: { detail: "Invalid key" } }))
    await expect(createFalAdapter({ fetch: bad.fetch }).test(KEY)).rejects.toMatchObject({ code: "unauthorized" })
    const broke = mockFetch(() => ({ status: 403, json: { detail: "Exhausted balance. Top up your balance at fal.ai/dashboard/billing." } }))
    await expect(createFalAdapter({ fetch: broke.fetch }).test(KEY)).rejects.toMatchObject({ code: "insufficient-credits" })
  })

  it("does not offer download authorization: fal's files are public", () => {
    expect(createFalAdapter({ fetch: mockFetch(() => ({})).fetch }).downloadAuthorization).toBeUndefined()
  })
})
