import type { StudioCustomProviderSpecInput } from "../studio-custom-providers"

/** A recipe provider with an image (sync base64), a video (async) and a transcript. */
export const recipeSpec = (): StudioCustomProviderSpecInput => ({
  id: "acme-media",
  label: "Acme Media",
  baseUrl: "https://api.acme.example/v1/",
  auth: { scheme: "bearer" },
  operations: {
    image: {
      shape: "http-recipe",
      recipe: {
        submit: { method: "POST", path: "/images", body: { type: "json", json: { model: "{{model}}", prompt: "{{prompt}}", n: "{{count}}", size: "{{resolution|default:1024x1024}}", seed: "{{seed}}" } } },
        result: { base64Path: "$.images[*].b64" },
      },
    },
    video: {
      shape: "http-recipe",
      recipe: {
        submit: { method: "POST", path: "/video/jobs", body: { type: "json", json: { model: "{{model}}", prompt: "{{prompt}}", duration: "{{duration|default:5}}", first_frame: "{{input_image}}" } } },
        ref: { id: "$.id" },
        poll: { request: { method: "GET", path: "/video/jobs/{{ref.id}}" }, statusPath: "$.status", doneValues: ["succeeded"], failedValues: ["failed"], progressPath: "$.progress", progressMax: 100, intervalMs: 2000 },
        cancel: { method: "DELETE", path: "/video/jobs/{{ref.id}}" },
        result: { urlsPath: "$.output.urls[*]", errorPath: "$.error.message" },
      },
    },
    transcript: {
      shape: "http-recipe",
      recipe: {
        submit: { method: "POST", path: "/transcribe", body: { type: "multipart", fields: { model: "{{model}}", language: "{{language}}" }, file: { field: "file", from: "input_audio" } } },
        result: { transcript: { textPath: "$.text", languagePath: "$.language", durationPath: "$.duration", segments: { itemsPath: "$.segments[*]", startPath: "$.start", endPath: "$.end", textPath: "$.text" } } },
      },
    },
  },
  models: [
    { id: "img-1", operation: "image", label: "Image One", maxCount: 2, resolutions: ["1024x1024"], price: { unit: "image", usd: 0.04 } },
    { id: "vid-1", operation: "video", durations: [5, 10], imageInput: "optional", price: { unit: "second", usd: 0.1 } },
    { id: "stt-1", operation: "transcript", timestamps: ["segments"], price: { unit: "minute", usd: 0.006 } },
  ],
})

export const compatSpec = (): StudioCustomProviderSpecInput => ({
  id: "together-like",
  label: "Together-like",
  baseUrl: "https://api.together-like.example/v1",
  auth: { scheme: "bearer" },
  operations: { image: { shape: "openai-compatible" }, speech: { shape: "openai-compatible" }, transcript: { shape: "openai-compatible", transcriptionBody: "multipart" } },
  models: [
    { id: "flux", operation: "image", price: { unit: "image", usd: 0.003 } },
    { id: "tts", operation: "speech", voices: [{ id: "alloy", label: "Alloy" }], price: { unit: "kchars", usd: 0.015 } },
    { id: "whisper", operation: "transcript", price: { unit: "minute", usd: 0.006 } },
  ],
})
