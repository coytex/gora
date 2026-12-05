import { beforeEach, describe, expect, it, vi } from "vitest"
const fixture = vi.hoisted(() => ({ profileKey: "server-a/profile-a", values: {} as Record<string, unknown> }))
vi.mock("../../../lib/atoms", () => Object.fromEntries(["defaultSubagentProviderAtom", "defaultSubagentModelIdAtom", "defaultSubagentCodexModelIdAtom", "defaultSubagentCodexThinkingAtom", "defaultSubagentCursorModelIdAtom"].map(key => [key, key])))
vi.mock("../../../lib/jotai-store", () => ({ appStore: { get: (key: string) => fixture.values[key] } }))
vi.mock("../../../lib/runtime-target", () => ({ getProfileKey: () => fixture.profileKey }))
vi.mock("../../../lib/trpc", () => ({ trpcClient: { codex: { models: { query: async () => ({ models: [] }) } } } }))
import { captureLegacySubagentSelection, serializeLegacySubagentSelection, assertLegacySubagentProfile } from "./legacy-subagent-selection"

beforeEach(() => {
  fixture.profileKey = "server-a/profile-a"
  fixture.values = { defaultSubagentProviderAtom: "cursor", defaultSubagentModelIdAtom: "sonnet", defaultSubagentCodexModelIdAtom: "future-coder", defaultSubagentCodexThinkingAtom: "high", defaultSubagentCursorModelIdAtom: "cursor-exact[1m]" }
})
describe("matching profile-bound legacy snapshot", () => {
  it.each([
    ["claude-code", "sonnet"], ["cursor", "cursor-exact[1m]"], ["kimi", null],
    ["opencode", "organization/router-model"], ["qwen", "organization/router-model"],
  ])("serializes only the matching model for %s", (provider, model) => {
    fixture.values.defaultSubagentProviderAtom = provider
    expect(serializeLegacySubagentSelection(captureLegacySubagentSelection(), { customModel: "organization/router-model" })).toEqual({ profileKey: "server-a/profile-a", provider, model })
  })
  it("combines split Codex effort only when the exact ID is advertised", () => {
    fixture.values.defaultSubagentProviderAtom = "codex"
    const saved = captureLegacySubagentSelection()
    expect(serializeLegacySubagentSelection(saved, { codexModels: [{ id: "future-coder/high", name: "Future High" }] }).model).toBe("future-coder/high")
    expect(serializeLegacySubagentSelection(saved, { codexModels: [{ id: "future-coder/low", name: "Future Low" }] }).model).toBe("future-coder")
  })
  it("preserves exact opaque Codex IDs and never appends effort twice", () => {
    fixture.values.defaultSubagentProviderAtom = "codex"
    fixture.values.defaultSubagentCodexModelIdAtom = "organization/exact-model/high"
    expect(serializeLegacySubagentSelection(captureLegacySubagentSelection()).model).toBe("organization/exact-model/high")
  })
  it.each(["claude-code", "codex", "cursor", "opencode"])("preserves valid opaque %s model bytes in the accepted snapshot", provider => {
    fixture.values.defaultSubagentProviderAtom = provider
    fixture.values.defaultSubagentModelIdAtom = "  exact model  "
    fixture.values.defaultSubagentCodexModelIdAtom = "  exact model/high  "
    fixture.values.defaultSubagentCursorModelIdAtom = "  exact model  "
    expect(serializeLegacySubagentSelection(captureLegacySubagentSelection(), { customModel: "  exact model  " }).model).toBe(provider === "codex" ? "  exact model/high  " : "  exact model  ")
  })
  it("captures preferences once and refuses admission after a profile switch", () => {
    const saved = captureLegacySubagentSelection()
    fixture.values.defaultSubagentProviderAtom = "codex"
    expect(serializeLegacySubagentSelection(saved).provider).toBe("cursor")
    fixture.profileKey = "server-b/profile-b"
    expect(() => assertLegacySubagentProfile(saved)).toThrow(/профил/i)
  })
})
