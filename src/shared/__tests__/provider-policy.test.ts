import { describe, expect, it } from "vitest"
import {
  CANONICAL_DEFAULT_PROVIDER,
  getSelectableProviderIds,
  providerSetupMessage,
  resolveProviderForNewWork,
  type ProviderAvailabilitySnapshot,
} from "../provider-policy"

function snapshot(
  available: ProviderAvailabilitySnapshot["availableProviderIds"],
): ProviderAvailabilitySnapshot {
  const providerStatus = (id: keyof ProviderAvailabilitySnapshot["providers"]) => ({
    id,
    label: id,
    configured: available.includes(id),
    available: available.includes(id),
    credentialSource: available.includes(id) ? ("settings" as const) : null,
    reason: available.includes(id) ? null : ("not-configured" as const),
    detail: null,
  })

  return {
    revision: 1,
    canonicalDefault: "cursor",
    availableProviderIds: available,
    providers: {
      cursor: providerStatus("cursor"),
      "claude-code": providerStatus("claude-code"),
      codex: providerStatus("codex"),
      opencode: providerStatus("opencode"),
      qwen: providerStatus("qwen"),
      kimi: providerStatus("kimi"),
    },
    customModel: null,
  }
}

describe("provider policy", () => {
  it("uses Cursor as the canonical default", () => {
    expect(CANONICAL_DEFAULT_PROVIDER).toBe("cursor")
    expect(resolveProviderForNewWork(undefined, snapshot(["cursor"]))).toBe(
      "cursor",
    )
  })

  it("keeps an explicit usable preference", () => {
    expect(
      resolveProviderForNewWork(
        "claude-code",
        snapshot(["cursor", "claude-code"]),
      ),
    ).toBe("claude-code")
  })

  it("prefers usable Cursor before another configured fallback", () => {
    expect(
      resolveProviderForNewWork("claude-code", snapshot(["cursor"])),
    ).toBe("cursor")
    expect(resolveProviderForNewWork("claude-code", snapshot(["codex"]))).toBe(
      "codex",
    )
  })

  it("exposes only available providers to selectors", () => {
    expect(getSelectableProviderIds(snapshot(["codex", "qwen"]))).toEqual([
      "codex",
      "qwen",
    ])
  })

  it("requires setup when no provider is available", () => {
    expect(resolveProviderForNewWork(undefined, snapshot([]))).toBeNull()
    expect(resolveProviderForNewWork(undefined, undefined)).toBeNull()
    expect(
      providerSetupMessage(snapshot([]).providers.cursor),
    ).toContain("Settings → Providers")
  })
})
