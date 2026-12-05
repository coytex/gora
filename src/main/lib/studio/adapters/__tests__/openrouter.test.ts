import { describe, expect, it } from "vitest"
import { withStudioModelDefaults, type StudioModel } from "../../../../../shared/studio"
import { StudioFailure } from "../../errors"
import { createOpenRouterAdapter } from "../openrouter"
import { KEY, mockFetch, PNG_BYTES } from "./fetch-mock"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const IMAGE_MODEL: StudioModel = withStudioModelDefaults({ provider: "openrouter", id: "black-forest-labs/flux.2-pro", kind: "image", label: "FLUX.2 Pro", description: null, imageInput: "optional", maxInputImages: 4, aspectRatios: [], resolutions: [], durations: [], maxCount: 4, audio: false, price: null })
const VIDEO_MODEL: StudioModel = { ...IMAGE_MODEL, id: "google/veo-3.1", kind: "video", durations: [4, 8], maxCount: 1, audio: true, maxInputImages: 2 }

const code = async (promise: Promise<unknown>) => ((await promise.catch((e) => e)) as StudioFailure)

describe("OpenRouter adapter", () => {
  it("maps the image catalog and skips models that take no pictures-in", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [
      { id: "black-forest-labs/flux.2-pro", name: "FLUX.2 Pro", description: "Fast", supported_aspect_ratios: ["1:1", "16:9"], supported_resolutions: ["1K", "2K"], pricing: { image: "0.03" } },
      { id: "vendor/text-in-only", architecture: { input_modalities: ["text"] } },
      { name: "no id" },
    ] } }))
    const models = await createOpenRouterAdapter({ fetch }).listModels(KEY, "image")
    expect(calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/images/models", method: "GET", headers: { authorization: `Bearer ${KEY}` } })
    expect(models).toHaveLength(2)
    expect(models[0]).toMatchObject({ provider: "openrouter", id: "black-forest-labs/flux.2-pro", label: "FLUX.2 Pro", imageInput: "optional", aspectRatios: ["1:1", "16:9"], resolutions: ["1K", "2K"], maxCount: 4, price: { unit: "image", usd: 0.03 } })
    expect(models[1]).toMatchObject({ id: "vendor/text-in-only", label: "vendor/text-in-only", imageInput: "none", maxInputImages: 0, price: null })
  })

  it("maps the video catalog: frames, durations, sound and the cheapest SKU per second", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [{
      id: "google/veo-3.1", name: "Veo 3.1", supported_resolutions: ["720p", "1080p"], supported_aspect_ratios: ["16:9", "9:16"], supported_durations: [4, 6, 8],
      supported_frame_images: ["first_frame", "last_frame"], generate_audio: true, pricing_skus: { with_audio: "0.40", without_audio: "0.20" },
    }] } }))
    const [model] = await createOpenRouterAdapter({ fetch }).listModels(KEY, "video")
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/videos/models")
    expect(model).toMatchObject({ kind: "video", imageInput: "optional", maxInputImages: 2, durations: [4, 6, 8], audio: true, maxCount: 1, resolutions: ["720p", "1080p"], price: { unit: "second", usd: 0.2 } })
  })

  it("tolerates a catalog in an unexpected shape", async () => {
    const { fetch } = mockFetch(() => ({ json: { something: "else" } }))
    expect(await createOpenRouterAdapter({ fetch }).listModels(KEY, "image")).toEqual([])
  })

  it("tests the key against /key", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: {} } }))
    await createOpenRouterAdapter({ fetch }).test(KEY)
    expect(calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/key", headers: { authorization: `Bearer ${KEY}` } })
  })

  it("submits an image synchronously and reads base64 output and the provider's cost", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [{ b64_json: PNG_BYTES.toString("base64"), media_type: "image/png" }], usage: { cost: 0.0312 } } }))
    const result = await createOpenRouterAdapter({ fetch }).submit(KEY, IMAGE_MODEL, req({ prompt: "a fox", aspectRatio: "16:9", resolution: "2K", count: 2, seed: 7 }), inputs([{ mime: "image/png", bytes: PNG_BYTES }]), NEVER_ABORTED)
    expect(result.state).toBe("done")
    if (result.state !== "done") return
    expect(result.costUsd).toBe(0.0312)
    expect(result.files).toEqual([{ kind: "bytes", bytes: PNG_BYTES }])
    expect(calls[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/images", method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" } })
    expect(calls[0]!.body).toEqual({
      model: "black-forest-labs/flux.2-pro", prompt: "a fox", n: 2, aspect_ratio: "16:9", resolution: "2K", seed: 7,
      input_references: [{ type: "image_url", image_url: { url: `data:image/png;base64,${PNG_BYTES.toString("base64")}` } }],
    })
  })

  it("accepts URL output too, and fails when there is no output", async () => {
    const urls = mockFetch(() => ({ json: { data: [{ url: "https://openrouter.ai/img/1.png" }] } }))
    const done = await createOpenRouterAdapter({ fetch: urls.fetch }).submit(KEY, IMAGE_MODEL, req({ prompt: "x", count: 1 }), inputs(), NEVER_ABORTED)
    expect(done).toMatchObject({ state: "done", files: [{ kind: "url", url: "https://openrouter.ai/img/1.png" }] })
    const empty = mockFetch(() => ({ json: { data: [] } }))
    expect((await code(createOpenRouterAdapter({ fetch: empty.fetch }).submit(KEY, IMAGE_MODEL, req({ prompt: "x", count: 1 }), inputs(), NEVER_ABORTED))).code).toBe("provider-error")
  })

  it("submits a video as a job and polls it to completion", async () => {
    const answers = [
      { status: 202, json: { id: "job-1", polling_url: "https://openrouter.ai/api/v1/videos/job-1", status: "pending" } },
      { json: { id: "job-1", status: "in_progress" } },
      { json: { id: "job-1", status: "completed", unsigned_urls: ["https://openrouter.ai/api/v1/videos/job-1/content?index=0"], usage: { cost: 3.2 } } },
    ]
    const { fetch, calls } = mockFetch(() => answers.shift()!)
    const adapter = createOpenRouterAdapter({ fetch })
    const submitted = await adapter.submit(KEY, VIDEO_MODEL, req({ prompt: "waves", duration: 8, resolution: "720p", aspectRatio: "16:9", audio: true, count: 1 }), inputs([{ mime: "image/png", bytes: PNG_BYTES }, { mime: "image/png", bytes: PNG_BYTES }]), NEVER_ABORTED)
    expect(submitted).toEqual({ state: "pending", ref: { id: "job-1" } })
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/videos")
    expect(calls[0]!.body).toMatchObject({
      model: "google/veo-3.1", prompt: "waves", duration: 8, resolution: "720p", aspect_ratio: "16:9", generate_audio: true,
      frame_images: [{ type: "image_url", frame_type: "first_frame" }, { type: "image_url", frame_type: "last_frame" }],
    })
    expect(await adapter.poll(KEY, { id: "job-1" })).toEqual({ state: "running", progress: null })
    expect(await adapter.poll(KEY, { id: "job-1" })).toEqual({ state: "done", files: [{ kind: "url", url: "https://openrouter.ai/api/v1/videos/job-1/content?index=0" }], costUsd: 3.2 })
    expect(calls[1]!.url).toBe("https://openrouter.ai/api/v1/videos/job-1")
  })

  it("falls back to the content endpoint when the finished job lists no URL", async () => {
    const { fetch } = mockFetch(() => ({ json: { status: "completed" } }))
    const done = await createOpenRouterAdapter({ fetch }).poll(KEY, { id: "job-2" })
    expect(done).toMatchObject({ state: "done", files: [{ kind: "url", url: "https://openrouter.ai/api/v1/videos/job-2/content?index=0" }] })
  })

  it("reports a failed, cancelled or expired job without throwing", async () => {
    const poll = async (json: unknown) => createOpenRouterAdapter({ fetch: mockFetch(() => ({ json })).fetch }).poll(KEY, { id: "j" })
    expect(await poll({ status: "failed", error: "Blocked by the content moderation system" })).toMatchObject({ state: "failed", error: { code: "moderation" } })
    expect(await poll({ status: "failed", error: { message: "GPU out of memory" } })).toMatchObject({ state: "failed", error: { code: "provider-error", message: "GPU out of memory" } })
    expect(await poll({ status: "cancelled" })).toMatchObject({ state: "failed", error: { code: "canceled" } })
    expect(await poll({ status: "expired" })).toMatchObject({ state: "failed", error: { code: "provider-error" } })
  })

  it("sends the key only to openrouter.ai when downloading", () => {
    const { downloadAuthorization } = createOpenRouterAdapter({ fetch: mockFetch(() => ({})).fetch })
    expect(downloadAuthorization!(KEY, new URL("https://openrouter.ai/api/v1/videos/j/content"))).toBe(`Bearer ${KEY}`)
    expect(downloadAuthorization!(KEY, new URL("https://storage.example.com/video.mp4"))).toBeNull()
    expect(downloadAuthorization!(KEY, new URL("https://openrouter.ai.evil.test/x"))).toBeNull()
    expect(downloadAuthorization!(KEY, new URL("http://openrouter.ai/x"))).toBeNull()
  })

  it("maps HTTP failures to the contract's codes and never lets the key through", async () => {
    const fail = async (status: number, json: unknown, headers: Record<string, string> = {}) =>
      code(createOpenRouterAdapter({ fetch: mockFetch(() => ({ status, json, headers })).fetch }).submit(KEY, IMAGE_MODEL, req({ prompt: "x", count: 1 }), inputs(), NEVER_ABORTED))
    expect((await fail(401, { error: { message: "No auth credentials found" } })).code).toBe("unauthorized")
    expect((await fail(402, { error: { code: "openrouter_credits", message: "Insufficient credits" } })).code).toBe("insufficient-credits")
    const inFlight = await fail(402, { error: { code: "openrouter_in_flight_budget", message: "Try again soon" } }, { "retry-after": "7" })
    expect(inFlight).toMatchObject({ code: "rate-limited", retryAfterMs: 7000 })
    expect((await fail(403, { error: { code: "openrouter_key_limit", message: "Key limit exceeded" } })).code).toBe("insufficient-credits")
    expect((await fail(403, { error: { message: "Input flagged by moderation" } })).code).toBe("moderation")
    expect((await fail(429, { error: { message: "slow down" } })).code).toBe("rate-limited")
    expect((await fail(400, { error: { message: "unsupported aspect_ratio" } })).code).toBe("bad-request")
    expect((await fail(502, { error: { message: "upstream failed" } })).code).toBe("provider-error")
    const leaked = await fail(400, { error: { message: `bad key ${KEY} and Authorization: Bearer ${KEY}` } })
    expect(leaked.message).not.toContain(KEY)
    expect(leaked.message).toContain("[hidden]")
  })

  it("maps a network failure to unreachable and a timeout to timeout", async () => {
    const down = mockFetch(() => Object.assign(new TypeError("fetch failed"), { cause: new Error("getaddrinfo ENOTFOUND openrouter.ai") }))
    expect((await code(createOpenRouterAdapter({ fetch: down.fetch }).test(KEY))).code).toBe("unreachable")
    const slow = mockFetch(() => Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }))
    expect((await code(createOpenRouterAdapter({ fetch: slow.fetch }).test(KEY))).code).toBe("timeout")
  })
})
