import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  BrowserWindow: class {},
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}))

import type { ProviderAvailabilitySnapshot } from "../../../../shared/provider-policy"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import { createProvidersRouter } from "./providers"

installRuntime(createTestRuntime({ profileRoot: "/tmp", isPackaged: true }))

function snapshot(cursorAvailable: boolean): ProviderAvailabilitySnapshot {
  const unavailable = (id: "claude-code" | "codex" | "opencode" | "qwen" | "kimi") => ({
    id,
    label: id,
    configured: false,
    available: false,
    credentialSource: null,
    reason: "not-configured" as const,
    detail: null,
  })
  return {
    revision: 1,
    canonicalDefault: "cursor",
    availableProviderIds: cursorAvailable ? ["cursor"] : [],
    providers: {
      cursor: {
        id: "cursor",
        label: "Cursor",
        configured: cursorAvailable,
        available: cursorAvailable,
        credentialSource: cursorAvailable ? "settings" : null,
        reason: cursorAvailable ? null : "not-configured",
        detail: null,
      },
      "claude-code": unavailable("claude-code"),
      codex: unavailable("codex"),
      opencode: unavailable("opencode"),
      qwen: unavailable("qwen"),
      kimi: unavailable("kimi"),
    },
    customModel: null,
  }
}

function fakeCredentials() {
  let cursorApiKey: string | null = null
  const listeners = new Set<(revision: number) => void>()
  let revision = 0
  return {
    service: {
      get revision() {
        return revision
      },
      subscribe(listener: (nextRevision: number) => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      async setCursorApiKey(apiKey: string) {
        cursorApiKey = apiKey
        revision += 1
        for (const listener of listeners) listener(revision)
      },
      async clearCursorApiKey() {
        cursorApiKey = null
        revision += 1
        for (const listener of listeners) listener(revision)
      },
      async setCodexApiKey() {},
      async clearCodexApiKey() {},
      async setCustomModel() {},
      async clearCustomModel() {},
      async migrateLegacy() {
        return false
      },
    },
    getCursorApiKey: () => cursorApiKey,
  }
}

describe("providers router", () => {
  it("stores a Cursor key even when the ACP probe fails", async () => {
    const credentials = fakeCredentials()
    const probeCursor = vi.fn(async () => ({
      installed: true,
      authenticated: false,
      models: [],
      detail: "Cursor rejected the credential.",
    }))
    const caller = createProvidersRouter({
      credentials: credentials.service,
      probeCursor,
      status: async () => snapshot(Boolean(credentials.getCursorApiKey())),
    }).createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } })

    const result = await caller.setCursorApiKey({
      apiKey: "cursor-candidate-secret",
    })
    expect(credentials.getCursorApiKey()).toBe("cursor-candidate-secret")
    expect(result.providers.cursor.available).toBe(true)
    expect(probeCursor).toHaveBeenCalled()
  })

  it("returns public status without echoing a stored key", async () => {
    const credentials = fakeCredentials()
    const caller = createProvidersRouter({
      credentials: credentials.service,
      probeCursor: async () => ({
        installed: true,
        authenticated: true,
        models: [{ modelId: "default[]", name: "Auto" }],
        detail: null,
      }),
      status: async () => snapshot(Boolean(credentials.getCursorApiKey())),
    }).createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } })

    const result = await caller.setCursorApiKey({
      apiKey: "cursor-candidate-secret",
    })
    expect(result.providers.cursor.available).toBe(true)
    expect(JSON.stringify(result)).not.toContain("cursor-candidate-secret")

    const cleared = await caller.clearCursorApiKey()
    expect(cleared.providers.cursor.available).toBe(false)
  })
})
