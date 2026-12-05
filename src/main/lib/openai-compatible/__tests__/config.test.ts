import { expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  safeStorage: {},
}))

import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import { discoverOpenAICompatibleModels, publicOpenAICompatibleProvider } from "../config"

installRuntime(createTestRuntime({ profileRoot: "/tmp" }))

const provider = {
  id: "openai:test" as const,
  name: "Synthetic",
  baseUrl: "https://example.test/v1",
  apiKey: "private-key",
  models: ["manual-model"],
  defaultModel: "manual-model",
  enabled: true,
}

it("returns public configuration without leaking API keys", () => {
  const publicRow = publicOpenAICompatibleProvider(provider)
  expect(publicRow.hasApiKey).toBe(true)
  expect(publicRow).not.toHaveProperty("apiKey")
  expect(JSON.stringify(publicRow)).not.toContain("private-key")
})

it("discovers models with main-process auth and forbids redirects", async () => {
  const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
    data: [{ id: "a" }, { id: "a" }, { id: "b" }],
  })))
  const result = await discoverOpenAICompatibleModels(provider, request)
  expect(result).toEqual({
    models: [{ id: "a", name: "a" }, { id: "b", name: "b" }],
    source: "remote",
  })
  expect(request).toHaveBeenCalledWith("https://example.test/v1/models", expect.objectContaining({
    redirect: "error",
    headers: expect.objectContaining({ Authorization: "Bearer private-key" }),
  }))
})

it("uses saved models on failure and never invents a static catalog", async () => {
  const fail = vi.fn<typeof fetch>(async () => new Response("Unauthorized", { status: 401 }))
  expect(await discoverOpenAICompatibleModels(provider, fail)).toMatchObject({
    source: "saved",
    models: [{ id: "manual-model", name: "manual-model" }],
    warning: expect.any(String),
  })
  await expect(discoverOpenAICompatibleModels(
    { ...provider, models: [] }, fail,
  )).rejects.toThrow("models")
})

import { redactSecret, testOpenAICompatibleEndpoint } from "../config"

const ok = (ids: string[]) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: ids.map(id => ({ id })) })))

it("applies the model filter to a successful discovery and reports how many the server lists", async () => {
  const filtered = { ...provider, models: ["b"], modelFilter: { mode: "only" as const, ids: ["b", "c"] } }
  const result = await discoverOpenAICompatibleModels(filtered, ok(["a", "b", "c", "d"]))
  expect(result).toEqual({ models: [{ id: "b", name: "b" }, { id: "c", name: "c" }], source: "remote", total: 4 })
  // «all» and rows without a filter offer everything and add no total.
  expect((await discoverOpenAICompatibleModels({ ...provider, modelFilter: { mode: "all", ids: [] } }, ok(["a", "b"]))).models).toHaveLength(2)
  expect(await discoverOpenAICompatibleModels(provider, ok(["a", "b"]))).not.toHaveProperty("total")
})

it("«Проверить» lists models without any saved provider and reports the time", async () => {
  const request = ok(["m1", "m2", "m1"])
  const result = await testOpenAICompatibleEndpoint({ baseUrl: "https://api.outrun.to/v1", apiKey: "typed-key" }, { request })
  expect(result).toMatchObject({ ok: true, models: [{ id: "m1" }, { id: "m2" }], usedStoredKey: false })
  expect(request).toHaveBeenCalledWith("https://api.outrun.to/v1/models", expect.objectContaining({ redirect: "error", headers: expect.objectContaining({ Authorization: "Bearer typed-key" }) }))
  expect(typeof (result as { ms: number }).ms).toBe("number")
})

it("«Проверить» sends the saved key only to the server it was saved for", async () => {
  const request = ok(["m"])
  const same = await testOpenAICompatibleEndpoint({ baseUrl: "https://example.test/v1" }, { request, stored: provider })
  expect(same).toMatchObject({ ok: true, usedStoredKey: true })
  expect(request.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: "Bearer private-key" } })
  const other = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [] })))
  const moved = await testOpenAICompatibleEndpoint({ baseUrl: "https://evil.test/v1" }, { request: other, stored: provider })
  expect(moved).toMatchObject({ ok: true, usedStoredKey: false })
  expect((other.mock.calls[0]![1] as { headers: Record<string, string> }).headers).not.toHaveProperty("Authorization")
})

it("«Проверить» names what went wrong and never echoes the key", async () => {
  const key = "sk-super-secret-1234"
  const run = (request: typeof fetch) => testOpenAICompatibleEndpoint({ baseUrl: "https://x.test/v1", apiKey: key }, { request })
  expect(await run(async () => new Response("no", { status: 401 }))).toMatchObject({ ok: false, code: "unauthorized", status: 401 })
  expect(await run(async () => new Response("no", { status: 403 }))).toMatchObject({ ok: false, code: "unauthorized" })
  expect(await run(async () => new Response("no", { status: 404 }))).toMatchObject({ ok: false, code: "not-found", status: 404 })
  expect(await run(async () => new Response("no", { status: 500 }))).toMatchObject({ ok: false, code: "http-error", status: 500 })
  expect(await run(async () => new Response("<html>", { status: 200 }))).toMatchObject({ ok: false, code: "invalid-response" })
  expect(await run(async () => new Response(JSON.stringify({ nope: 1 })))).toMatchObject({ ok: false, code: "invalid-response" })
  expect(await run(async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }) })).toMatchObject({ ok: false, code: "timeout" })
  expect(await run(async () => { throw new TypeError(`fetch failed: connect ECONNREFUSED ${key}`) })).toMatchObject({ ok: false, code: "unreachable" })
  expect(await run(async () => { throw new TypeError("unexpected redirect") })).toMatchObject({ ok: false, code: "redirect" })
  const big = new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1_500_000)); controller.enqueue(new Uint8Array(1_500_000)); controller.close() } }))
  expect(await run(async () => big)).toMatchObject({ ok: false, code: "too-large" })
  for (const request of [
    async () => { throw new TypeError(`bad ${key} Bearer ${key}`) },
    async () => new Response(`echo ${key}`, { status: 500 }),
  ] as Array<typeof fetch>) expect(JSON.stringify(await run(request))).not.toContain(key)
})

it("redacts a key and bearer tokens from any text", () => {
  expect(redactSecret("failed with sk-abc12345 here", "sk-abc12345")).toBe("failed with [hidden] here")
  expect(redactSecret("Authorization: Bearer abcdefghijklmnop", undefined)).toBe("Authorization: Bearer [hidden]")
})
