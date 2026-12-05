import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { ProviderCredentialService, type ProviderSecrets, type StoredOpenAICompatibleProvider } from "../../provider-credentials"
import type { SafeStorageLike } from "../../safe-storage"
import { createStudioKeys, keyTail, resolveKeyFrom, reusedKey } from "../keys"

const connection = (over: Partial<StoredOpenAICompatibleProvider>): StoredOpenAICompatibleProvider => ({
  id: "openai:00000000-0000-4000-8000-000000000001", name: "Подключение", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-connection-key-1111",
  models: [], defaultModel: null, enabled: true, ...over,
})

describe("studio key resolution", () => {
  it("prefers the key saved in Студия over anything reused", () => {
    const secrets: ProviderSecrets = { studio: { openrouter: "sk-or-own-key-0000" }, openaiCompatible: [connection({})] }
    expect(resolveKeyFrom("openrouter", secrets)).toEqual({ key: "sk-or-own-key-0000", source: "studio", reusedFrom: null })
  })

  it("reuses an OpenRouter connection before the Claude Code slot", () => {
    const secrets: ProviderSecrets = {
      openaiCompatible: [connection({ name: "OpenRouter" })],
      customModel: { model: "x", baseUrl: "https://openrouter.ai/api", token: "sk-or-slot-key-2222" },
    }
    expect(reusedKey("openrouter", secrets)).toEqual({ key: "sk-or-connection-key-1111", source: "reused", reusedFrom: "OpenRouter" })
  })

  it("falls back to the Claude Code slot only when it points at OpenRouter", () => {
    const slot = (baseUrl: string): ProviderSecrets => ({ customModel: { model: "x", baseUrl, token: "sk-or-slot-key-2222" } })
    expect(reusedKey("openrouter", slot("https://openrouter.ai/api"))?.key).toBe("sk-or-slot-key-2222")
    expect(reusedKey("openrouter", slot("https://api.moonshot.ai/anthropic"))).toBeNull()
  })

  it("skips disabled connections and connections without a key", () => {
    const secrets: ProviderSecrets = { openaiCompatible: [connection({ enabled: false }), connection({ apiKey: "" })] }
    expect(reusedKey("openrouter", secrets)).toBeNull()
  })

  it("reuses an OpenAI connection by base URL, then the voice key", () => {
    const openai = connection({ name: "OpenAI", baseUrl: "https://api.openai.com/v1/", apiKey: "sk-openai-connection-3333" })
    expect(reusedKey("openai", { openaiCompatible: [openai], voice: { openai: "sk-voice-4444" } })?.key).toBe("sk-openai-connection-3333")
    expect(reusedKey("openai", { voice: { openai: "sk-voice-key-4444" } })).toMatchObject({ key: "sk-voice-key-4444", source: "reused" })
    expect(reusedKey("openai", { openaiCompatible: [connection({})] })).toBeNull()
  })

  it("never reuses a key for fal or Replicate", () => {
    expect(resolveKeyFrom("fal", { openaiCompatible: [connection({})], voice: { openai: "sk-voice-key-4444" } })).toBeNull()
    expect(resolveKeyFrom("replicate", {})).toBeNull()
  })

  it("shows only the last four characters, and nothing for a short key", () => {
    expect(keyTail("sk-or-v1-abcdefghijklmnop")).toBe("mnop")
    expect(keyTail("short")).toBeNull()
  })
})

describe("studio keys in the credential store", () => {
  const directories: string[] = []
  afterEach(async () => { await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })
  const storage: SafeStorageLike = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(Buffer.from(value).toString("base64")),
    decryptString: (value) => Buffer.from(value.toString(), "base64").toString(),
  }

  it("saves, normalizes and clears a Студия key; the file holds no plain text", async () => {
    const directory = await mkdtemp(join(tmpdir(), "gora-studio-keys-"))
    directories.push(directory)
    const filePath = join(directory, "provider-credentials.bin")
    const service = new ProviderCredentialService({ filePath, safeStorage: storage })
    await service.setStudioKey("fal", "  fal-key-id:fal-key-secret  ")
    await service.setStudioKey("replicate", "r8_replicatekey1234")
    expect((await service.getSecrets()).studio).toEqual({ fal: "fal-key-id:fal-key-secret", replicate: "r8_replicatekey1234" })
    expect((await readFile(filePath)).toString()).not.toContain("fal-key-secret")
    await service.setStudioKey("fal", "")
    await service.setStudioKey("replicate", "")
    expect((await service.getSecrets()).studio).toBeUndefined()
  })
})

describe("studio keys of custom providers in the credential store", () => {
  const directories: string[] = []
  afterEach(async () => { await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })
  const storage: SafeStorageLike = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(Buffer.from(value).toString("base64")),
    decryptString: (value) => Buffer.from(value.toString(), "base64").toString(),
  }

  it("keeps a key per provider and slot, encrypted, apart from the built-in keys; clearing removes the provider's whole entry", async () => {
    const directory = await mkdtemp(join(tmpdir(), "gora-studio-custom-keys-"))
    directories.push(directory)
    const filePath = join(directory, "provider-credentials.bin")
    const service = new ProviderCredentialService({ filePath, safeStorage: storage })
    await service.setStudioKey("fal", "fal-key-id:fal-key-secret")
    await service.setStudioCustomKey("acme-media", "api_key", "  custom-secret-value-1  ")
    await service.setStudioCustomKey("acme-media", "extra", "custom-secret-value-2")
    await service.setStudioCustomKey("other-one", "api_key", "custom-secret-value-3")
    const secrets = await service.getSecrets()
    expect(secrets.studioCustom).toEqual({ "acme-media": { api_key: "custom-secret-value-1", extra: "custom-secret-value-2" }, "other-one": { api_key: "custom-secret-value-3" } })
    expect(secrets.studio).toEqual({ fal: "fal-key-id:fal-key-secret" })
    expect((await readFile(filePath)).toString()).not.toContain("custom-secret-value")
    await service.setStudioCustomKey("acme-media", "extra", "")
    expect((await service.getSecrets()).studioCustom?.["acme-media"]).toEqual({ api_key: "custom-secret-value-1" })
    await service.clearStudioCustomKeys("acme-media")
    expect((await service.getSecrets()).studioCustom).toEqual({ "other-one": { api_key: "custom-secret-value-3" } })
    await service.clearStudioCustomKeys("other-one")
    expect((await service.getSecrets()).studioCustom).toBeUndefined()
    expect((await service.getSecrets()).studio).toEqual({ fal: "fal-key-id:fal-key-secret" })
  })

  it("a custom provider has no reused key, and a provider id outside the custom form is never stored", async () => {
    const keys = createStudioKeys({ resolveKey: async () => null })
    expect(await keys.resolve("custom:acme-media")).toBeNull()
    const directory = await mkdtemp(join(tmpdir(), "gora-studio-custom-keys-"))
    directories.push(directory)
    const service = new ProviderCredentialService({ filePath: join(directory, "p.bin"), safeStorage: storage })
    await service.setStudioCustomKey("Not A Slug", "api_key", "custom-secret-value-9")
    await service.setStudioCustomKey("acme-media", "bad slot", "custom-secret-value-9")
    expect((await service.getSecrets()).studioCustom).toBeUndefined()
  })
})

describe("studio keys for local providers", () => {
  it("gives a keyless provider an empty key with source none, and touches no stored secret", async () => {
    const keys = createStudioKeys()
    expect(await keys.resolve("local-server")).toEqual({ key: "", source: "none", reusedFrom: null })
    expect(await keys.resolve("local-mac")).toEqual({ key: "", source: "none", reusedFrom: null })
  })
})
