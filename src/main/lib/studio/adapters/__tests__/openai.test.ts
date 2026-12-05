import { describe, expect, it } from "vitest"
import { withStudioModelDefaults, type StudioModel } from "../../../../../shared/studio"
import { StudioFailure } from "../../errors"
import { createOpenAiAdapter } from "../openai"
import { KEY, mockFetch, PNG_BYTES } from "./fetch-mock"
import { inputs, NEVER_ABORTED, req } from "./request-fixtures"

const GPT: StudioModel = withStudioModelDefaults({ provider: "openai", id: "gpt-image-2", kind: "image", label: "gpt-image-2", description: null, imageInput: "optional", maxInputImages: 16, aspectRatios: ["1:1", "3:2", "2:3"], resolutions: [], durations: [], maxCount: 4, audio: false, price: null })

describe("OpenAI adapter", () => {
  it("lists only the image models, with their families' capabilities, and nothing for video", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [{ id: "gpt-4o" }, { id: "gpt-image-2" }, { id: "dall-e-3" }, { id: "text-embedding-3" }, { id: "chatgpt-image-latest" }] } }))
    const adapter = createOpenAiAdapter({ fetch })
    const models = await adapter.listModels(KEY, "image")
    expect(calls[0]).toMatchObject({ url: "https://api.openai.com/v1/models", headers: { authorization: `Bearer ${KEY}` } })
    expect(models.map((m) => m.id)).toEqual(["gpt-image-2", "dall-e-3", "chatgpt-image-latest"])
    expect(models[0]).toMatchObject({ imageInput: "optional", maxInputImages: 16, maxCount: 4, aspectRatios: ["1:1", "3:2", "2:3"] })
    expect(models[1]).toMatchObject({ imageInput: "none", maxCount: 1 })
    expect(await adapter.listModels(KEY, "video")).toEqual([])
    expect(calls).toHaveLength(1)
  })

  it("generates with JSON and reads base64", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [{ b64_json: PNG_BYTES.toString("base64") }, { b64_json: PNG_BYTES.toString("base64") }] } }))
    const result = await createOpenAiAdapter({ fetch }).submit(KEY, GPT, req({ prompt: "a cat", aspectRatio: "3:2", count: 2 }), inputs(), NEVER_ABORTED)
    expect(calls[0]).toMatchObject({ url: "https://api.openai.com/v1/images/generations", method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" } })
    expect(calls[0]!.body).toEqual({ model: "gpt-image-2", prompt: "a cat", n: 2, size: "1536x1024" })
    expect(result).toMatchObject({ state: "done", costUsd: null })
    expect(result.state === "done" && result.files).toHaveLength(2)
  })

  it("asks dall-e-3 for base64 explicitly", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [{ b64_json: PNG_BYTES.toString("base64") }] } }))
    await createOpenAiAdapter({ fetch }).submit(KEY, { ...GPT, id: "dall-e-3", imageInput: "none", maxCount: 1 }, req({ prompt: "a cat", count: 1 }), inputs(), NEVER_ABORTED)
    expect(calls[0]!.body).toEqual({ model: "dall-e-3", prompt: "a cat", response_format: "b64_json" })
  })

  it("edits with multipart when reference images are attached", async () => {
    const { fetch, calls } = mockFetch(() => ({ json: { data: [{ b64_json: PNG_BYTES.toString("base64") }] } }))
    await createOpenAiAdapter({ fetch }).submit(KEY, GPT, req({ prompt: "make it night", aspectRatio: "1:1", count: 1 }), inputs([{ mime: "image/png", bytes: PNG_BYTES }, { mime: "image/jpeg", bytes: PNG_BYTES }]), NEVER_ABORTED)
    const call = calls[0]!
    expect(call.url).toBe("https://api.openai.com/v1/images/edits")
    expect(call.headers.authorization).toBe(`Bearer ${KEY}`)
    // fetch sets the multipart boundary itself: a hand-written content-type would break it.
    expect(call.headers["content-type"]).toBeUndefined()
    expect(call.form!.get("model")).toBe("gpt-image-2")
    expect(call.form!.get("prompt")).toBe("make it night")
    expect(call.form!.get("size")).toBe("1024x1024")
    const files = call.form!.getAll("image[]") as File[]
    expect(files.map((f) => [f.name, f.type])).toEqual([["image-1.png", "image/png"], ["image-2.jpg", "image/jpeg"]])
  })

  it("maps moderation blocks, credit and key errors", async () => {
    const fail = async (status: number, json: unknown) => ((await createOpenAiAdapter({ fetch: mockFetch(() => ({ status, json })).fetch }).submit(KEY, GPT, req({ prompt: "x", count: 1 }), inputs(), NEVER_ABORTED).catch((e) => e)) as StudioFailure)
    expect((await fail(400, { error: { code: "moderation_blocked", message: "Your request was rejected by the safety system" } })).code).toBe("moderation")
    expect((await fail(401, { error: { message: `Incorrect API key provided: ${KEY}` } })).message).not.toContain(KEY)
    expect((await fail(401, { error: { message: "Incorrect API key" } })).code).toBe("unauthorized")
    expect((await fail(429, { error: { code: "insufficient_quota", message: "You exceeded your current quota" } })).code).toBe("insufficient-credits")
    expect((await fail(429, { error: { message: "Rate limit reached for requests" } })).code).toBe("rate-limited")
    expect((await fail(400, { error: { message: "Invalid size" } })).code).toBe("bad-request")
  })
})
