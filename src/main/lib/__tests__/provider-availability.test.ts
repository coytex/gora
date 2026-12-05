import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
  },
}))

import { installRuntime } from "../../runtime"
import { createTestRuntime } from "../../runtime/testing"
import {
  assertProviderAvailable,
  buildProviderAvailability,
  ProviderUnavailableError,
} from "../provider-availability"

installRuntime(createTestRuntime({ profileRoot: "/tmp", isPackaged: true }))

describe("provider availability", () => {
  it("hides every unconfigured provider", () => {
    const result = buildProviderAvailability({
      secrets: {},
      claudeCredentialPresent: false,
      codexCliConnected: false,
      cursorProbe: {
        installed: true,
        authenticated: false,
        models: [],
        detail: null,
      },
    })

    expect(result.availableProviderIds).toEqual([])
    expect(
      Object.values(result.providers).every((provider) => !provider.available),
    ).toBe(true)
  })

  it("shows Cursor from configured credentials without a live startup probe", () => {
    const configured = buildProviderAvailability({
      secrets: { cursorApiKey: "cursor-key" },
      cursorProbe: {
        installed: false,
        authenticated: false,
        models: [],
        detail: "Transient runtime probe failure",
      },
    })

    expect(configured.availableProviderIds).toEqual(["cursor"])
    expect(configured.providers.cursor).toMatchObject({
      configured: true,
      available: true,
      credentialSource: "settings",
    })

    const removed = buildProviderAvailability({
      secrets: {},
      cursorProbe: {
        installed: true,
        authenticated: true,
        models: [],
        detail: null,
      },
    })

    expect(removed.availableProviderIds).not.toContain("cursor")
    expect(removed.providers.cursor.available).toBe(false)
  })

  it("does not mistake an installed Cursor runtime for configuration", () => {
    const result = buildProviderAvailability({
      secrets: {},
      cursorProbe: {
        installed: true,
        authenticated: true,
        models: [],
        detail: null,
      },
    })

    expect(result.providers.cursor).toMatchObject({
      configured: false,
      available: false,
      reason: "not-configured",
    })
  })

  it("publishes status without provider secrets", () => {
    const result = buildProviderAvailability({
      secrets: {
        cursorApiKey: "cursor-secret",
        codexApiKey: "codex-secret",
        customModel: {
          model: "anthropic/claude-sonnet",
          baseUrl: "https://openrouter.ai/api/v1",
          token: "openrouter-secret",
        },
      },
      cursorProbe: {
        installed: true,
        authenticated: true,
        models: [],
        detail: null,
      },
    })

    expect(JSON.stringify(result)).not.toContain("cursor-secret")
    expect(JSON.stringify(result)).not.toContain("codex-secret")
    expect(JSON.stringify(result)).not.toContain("openrouter-secret")
    expect(result.availableProviderIds).toEqual([
      "cursor",
      "claude-code",
      "codex",
      "opencode",
      "qwen",
    ])
  })

  it("ignores ambient environment keys as provider configuration", () => {
    const result = buildProviderAvailability({
      secrets: {},
      environment: {
        CURSOR_API_KEY: "ambient-cursor",
        ANTHROPIC_API_KEY: "ambient-claude",
        OPENROUTER_API_KEY: "ambient-openrouter",
        OPENROUTER_MODEL: "ambient-model",
      },
      claudeCredentialPresent: false,
      codexCliConnected: false,
    } as any)

    expect(result.availableProviderIds).toEqual([])
  })

  it("rejects backend execution for an unavailable provider", async () => {
    const unavailable = buildProviderAvailability({
      secrets: {},
      claudeCredentialPresent: false,
      codexCliConnected: false,
    })

    await expect(
      assertProviderAvailable("claude-code", async () => unavailable),
    ).rejects.toBeInstanceOf(ProviderUnavailableError)
    await expect(
      assertProviderAvailable("claude-code", async () => unavailable),
    ).rejects.toThrow("Settings → Providers")
  })

  it("makes Kimi available from a CLI login or a stored Moonshot key, only when installed", () => {
    const missing = buildProviderAvailability({ kimiCli: { installed: false, loggedIn: true } })
    expect(missing.providers.kimi.available).toBe(false)
    expect(missing.providers.kimi.reason).toBe("runtime-missing")

    const needsLogin = buildProviderAvailability({ kimiCli: { installed: true, loggedIn: false } })
    expect(needsLogin.providers.kimi.reason).toBe("not-configured")

    const viaKey = buildProviderAvailability({
      kimiCli: { installed: true, loggedIn: false },
      secrets: { kimi: { apiKey: "sk-1", model: "m", baseUrl: "https://api.moonshot.ai/v1" } },
    })
    expect(viaKey.providers.kimi.available).toBe(true)
    expect(viaKey.providers.kimi.credentialSource).toBe("settings")
  })

  it("treats both OpenRouter base URLs as OpenRouter for OpenCode and Qwen", () => {
    for (const baseUrl of ["https://openrouter.ai/api", "https://openrouter.ai/api/v1"]) {
      const result = buildProviderAvailability({
        secrets: { customModel: { model: "anthropic/claude-sonnet-5", baseUrl, token: "sk-or-1" } },
      })
      expect(result.providers.opencode.available).toBe(true)
      expect(result.providers.qwen.available).toBe(true)
    }
  })
  it("exposes enabled direct servers without requiring a CLI or exposing their keys", () => {
    const result = buildProviderAvailability({
      secrets: {
        openaiCompatible: [{
          id: "openai:local",
          name: "Local",
          baseUrl: "http://localhost:1234/v1",
          apiKey: "secret-not-public",
          models: ["local-model"],
          defaultModel: "local-model",
          enabled: true,
        }],
      },
    })
    expect(result.openaiCompatible).toMatchObject([{ id: "openai:local", hasApiKey: true }])
    expect(JSON.stringify(result)).not.toContain("secret-not-public")
    expect(result.openaiCompatible![0]).not.toHaveProperty("apiKey")
  })


  it("carries how ready every ACP agent is, so the chat gate and the picker read one answer", () => {
    const acpAgents = [
      { id: "acp:grok", label: "Grok", state: "signed-out" as const, available: false, detail: "Grok is not signed in." },
      { id: "opencode", label: "OpenCode", state: "ready" as const, available: true, detail: null },
    ]
    expect(buildProviderAvailability({ secrets: {}, acpAgents }).acpAgents).toEqual(acpAgents)
    // A per-provider reading leaves the list out rather than reporting agents it did not look at.
    expect(buildProviderAvailability({ secrets: {} })).not.toHaveProperty("acpAgents")
  })
})
