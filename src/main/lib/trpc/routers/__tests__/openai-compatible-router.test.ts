import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, vi } from "vitest"

vi.mock("electron", () => ({ safeStorage: { isEncryptionAvailable: () => true, encryptString: (v: string) => Buffer.from(v), decryptString: (v: Buffer) => v.toString() } }))

import { installRuntime } from "../../../../runtime"
import { createTestRuntime, createTestSecretStore } from "../../../../runtime/testing"
import { createHeadlessContext, createLocalRendererContext, router } from "../../index"
import { getProviderCredentialService } from "../../../provider-credentials"
import { openaiCompatibleRouter } from "../openai-compatible"

installRuntime(createTestRuntime({ profileRoot: mkdtempSync(join(tmpdir(), "gora-compat-router-")), secrets: createTestSecretStore({ protected: true }) }))
const caller = router({ openaiCompatible: openaiCompatibleRouter }).createCaller(createLocalRendererContext({ getWindow: () => null, windowId: null })).openaiCompatible

it("test() does not save anything and answers with a classified failure when the server is unreachable", async () => {
  const before = (await getProviderCredentialService().getSecrets()).openaiCompatible ?? []
  const result = await caller.test({ baseUrl: "http://127.0.0.1:1/v1", apiKey: "sk-typed-secret" })
  expect(result.ok).toBe(false)
  expect(JSON.stringify(result)).not.toContain("sk-typed-secret")
  expect((await getProviderCredentialService().getSecrets()).openaiCompatible ?? []).toEqual(before)
  expect(await caller.list()).toHaveLength(before.length)
})

it("setClaudeCode() copies the preset's Anthropic endpoint and the stored key into the Claude Code slot, and off clears it only while it points there", async () => {
  const saved = await caller.save({ name: "Outrun", baseUrl: "https://api.outrun.to/v1", apiKey: "outrun-key", presetId: "outrun" })
  const service = getProviderCredentialService()
  expect(await caller.setClaudeCode({ id: saved.id, enabled: true })).toMatchObject({ enabled: true, anthropicBaseUrl: "https://api.outrun.to" })
  expect((await service.getSecrets()).customModel).toEqual({ model: "claude-sonnet-4-6", baseUrl: "https://api.outrun.to", token: "outrun-key" })
  await caller.setClaudeCode({ id: saved.id, enabled: true, model: "claude-opus-4" })
  expect((await service.getSecrets()).customModel?.model).toBe("claude-opus-4")
  // The slot now belongs to someone else: switching this provider off must not clear it.
  await service.setCustomModel({ model: "m", baseUrl: "https://other.example", token: "other-key" })
  await caller.setClaudeCode({ id: saved.id, enabled: false })
  expect((await service.getSecrets()).customModel?.baseUrl).toBe("https://other.example")
  await service.setCustomModel({ model: "m", baseUrl: "https://api.outrun.to/", token: "outrun-key" })
  await caller.setClaudeCode({ id: saved.id, enabled: false })
  expect((await service.getSecrets()).customModel).toBeUndefined()
})

it("setClaudeCode() refuses a provider with no Anthropic endpoint or no key", async () => {
  const plain = await caller.save({ name: "Local", baseUrl: "http://localhost:8080/v1" })
  await expect(caller.setClaudeCode({ id: plain.id, enabled: true })).rejects.toThrow(/Anthropic endpoint/)
  const keyless = await caller.save({ name: "Outrun2", baseUrl: "https://api.outrun.to/v1", presetId: "outrun" })
  await expect(caller.setClaudeCode({ id: keyless.id, enabled: true })).rejects.toThrow(/API key/)
})

it("the headless model-tool context cannot call it", async () => {
  const internal = router({ openaiCompatible: openaiCompatibleRouter }).createCaller(createHeadlessContext("model-tool")).openaiCompatible
  const row = await caller.save({ name: "Outrun3", baseUrl: "https://api.outrun.to/v1", apiKey: "k3", presetId: "outrun" })
  await expect(internal.setClaudeCode({ id: row.id, enabled: true })).rejects.toBeDefined()
  expect((await getProviderCredentialService().getSecrets()).customModel).toBeUndefined()
})
