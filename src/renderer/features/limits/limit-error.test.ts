/** A run that fails on a limit: the human message, the toast, and the provider to switch to. */
import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({
  overview: undefined as any,
  status: undefined as any,
  toasts: [] as Array<{ kind: string; title: string; options: any }>,
}))
vi.mock("sonner", () => ({
  toast: {
    error: (title: string, options: any) => f.toasts.push({ kind: "error", title, options }),
    success: (title: string, options: any) => f.toasts.push({ kind: "success", title, options }),
  },
}))
vi.mock("../../contexts/TRPCProvider", () => ({ getQueryClient: () => ({ getQueryData: () => f.overview }) }))
vi.mock("../../lib/trpc", () => ({ trpc: { limits: { overview: {} } } }))
vi.mock("@trpc/react-query", () => ({ getQueryKey: () => ["limits", "overview"] }))
vi.mock("../agents/lib/provider-status-cache", () => ({ getProviderStatusCached: async () => f.status }))
vi.mock("./open-limits", () => ({ openLimitsSettings: () => {} }))
vi.mock("../../lib/i18n", async () => {
  const { catalogs } = await import("../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../shared/i18n")
  const t = createTranslator(catalogs)
  return { currentLocale: () => "ru", translate: (key: string, params?: any) => t("ru", key, params) }
})
import { alternativeProvider, describeLimitError, handleLimitErrorChunk, limitOfErrorChunk } from "./limit-error"

const NOW = Date.now()
const entry = (key: string, providerIds: string[], extra: any = {}) => ({
  key, family: "claude", label: key === "codex" ? "Codex" : "Claude", account: null, plan: null, providerIds, windows: [], credits: null,
  updatedAt: NOW, source: "run", note: null, blockedUntil: null, estimate: null, ...extra,
})
const provider = (id: string, available = true) => ({ id, label: id, configured: true, available, credentialSource: "oauth", reason: null, detail: null })

beforeEach(() => {
  f.toasts = []
  f.overview = { at: NOW, providers: [entry("claude:acc", ["claude-code"]), entry("codex", ["codex"])] }
  f.status = {
    revision: 1, canonicalDefault: "cursor", customModel: null,
    providers: { cursor: provider("cursor", false), "claude-code": provider("claude-code"), codex: provider("codex"), opencode: provider("opencode", false), qwen: provider("qwen", false), kimi: provider("kimi") },
    availableProviderIds: ["claude-code", "codex", "kimi"],
    openaiCompatible: [{ id: "openai:local", name: "LiteLLM", baseUrl: "http://llm:4000/v1", models: [], defaultModel: null, enabled: true, hasApiKey: false }],
  }
})

describe("limit error mapping", () => {
  it("prefers the server's parsed limit and falls back to the text", () => {
    const resetsAt = NOW + 3_600_000
    expect(limitOfErrorChunk({ errorText: "whatever", debugInfo: { limit: { kind: "usage", family: "codex", windowKind: null, resetsAt } } })?.resetsAt).toBe(resetsAt)
    expect(limitOfErrorChunk({ errorText: "You've hit your weekly limit · resets 5pm (UTC)" })).toMatchObject({ family: "claude", windowKind: "week" })
    expect(limitOfErrorChunk({ errorText: "Claude streaming error" })).toBeNull()
  })

  it("writes «Лимит … исчерпан» with the block from the overview when the text has no reset", () => {
    expect(describeLimitError("claude-code", { kind: "usage", family: "claude", windowKind: null, resetsAt: null })).toBe("Лимит Claude исчерпан")
    f.overview.providers[0].blockedUntil = NOW + 2 * 3_600_000
    expect(describeLimitError("claude-code", { kind: "usage", family: null, windowKind: null, resetsAt: null })).toMatch(/^Лимит Claude исчерпан до \d\d:\d\d$|^Лимит Claude исчерпан до завтра \d\d:\d\d$/)
    expect(describeLimitError("openai:x", { kind: "credits", family: null, windowKind: null, resetsAt: null })).toBe("Кредиты openai:x закончились")
  })

  it("rewrites the error chunk and offers a provider that is not at its limit", async () => {
    f.overview.providers[1] = entry("codex", ["codex"], { blockedUntil: NOW + 3_600_000 })
    const chunk = { type: "error", errorText: "You've hit your weekly limit · resets 5pm (UTC)", debugInfo: { category: "SDK_ERROR" } }
    const out = handleLimitErrorChunk(chunk, { providerId: "claude-code", subChatId: "sub-1", replay: false })
    expect(out?.errorText).toMatch(/^Лимит Claude исчерпан до /)
    expect(out?.debugInfo).toMatchObject({ category: "USAGE_LIMIT", rawErrorText: chunk.errorText, limit: { family: "claude" } })
    await vi.waitFor(() => expect(f.toasts).toHaveLength(2))
    expect(f.toasts[1]!.options.action.label).toBe("Переключить на Kimi CLI")
  })

  it("does not toast when an old run is replayed, and ignores other errors", () => {
    expect(handleLimitErrorChunk({ type: "error", errorText: "You've hit your usage limit." }, { providerId: "codex", subChatId: "s", replay: true })?.errorText).toBe("Лимит Codex исчерпан")
    expect(f.toasts).toHaveLength(0)
    expect(handleLimitErrorChunk({ type: "error", errorText: "Network error" }, { providerId: "codex", subChatId: "s", replay: false })).toBeNull()
  })

  it("falls back to a local model when every agent is at its limit", async () => {
    f.overview.providers = [entry("claude:acc", ["claude-code"]), entry("codex", ["codex"], { blockedUntil: 0, updatedAt: NOW }), entry("kimi", ["kimi"], { windows: [{ id: "limit_5h", kind: "session", minutes: 300, usedPercent: 99, resetsAt: NOW + 60_000 }] })]
    expect(await alternativeProvider("claude-code")).toEqual({ id: "openai:local", label: "LiteLLM" })
    f.status.openaiCompatible = []
    expect(await alternativeProvider("claude-code")).toBeNull()
  })
})
