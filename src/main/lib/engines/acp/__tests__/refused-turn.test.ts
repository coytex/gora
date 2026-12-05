import { describe, expect, it, vi } from "vitest"
import { refusedTurnChunk, type RefusedTurnDeps } from "../refused-turn"

const QUOTA = { name: "APIProviderQuotaExhaustedError", message: "You've reached your monthly usage limit for this billing cycle.", statusCode: 429, at: 1 }
const deps = (error: typeof QUOTA | null, limit: unknown = { kind: "usage" }): RefusedTurnDeps & { record: ReturnType<typeof vi.fn> } => ({
  read: vi.fn(() => error),
  limitInfo: vi.fn(() => ({ limit })) as never,
  record: vi.fn() as never,
}) as never

describe("a Kimi turn that ended empty because the provider refused it", () => {
  it("shows the provider's own text and records a usage limit", () => {
    const d = deps(QUOTA)
    const chunk = refusedTurnChunk("kimi", "session-12345678", 1000, d) as { type: string; errorText: string; debugInfo?: { category: string } }
    expect(chunk).toMatchObject({ type: "error", errorText: "Kimi: You've reached your monthly usage limit for this billing cycle.", debugInfo: { category: "USAGE_LIMIT" } })
    expect(d.read).toHaveBeenCalledWith("session-12345678", 1000)
    expect(d.record).toHaveBeenCalledWith("kimi", { kind: "usage" })
  })

  it("an error that is not a limit is shown without marking the engine limited", () => {
    const d = deps({ ...QUOTA, name: "AuthError", message: "Invalid key" }, null)
    const chunk = refusedTurnChunk("kimi", "session-12345678", 0, d) as { errorText: string; debugInfo?: unknown }
    expect(chunk.errorText).toBe("Kimi: Invalid key")
    expect(chunk.debugInfo).toBeUndefined()
    expect(d.record).not.toHaveBeenCalled()
  })

  it("another engine, or a log with no failed request, leaves the generic empty-answer text", () => {
    const d = deps(QUOTA)
    expect(refusedTurnChunk("cursor", "session-12345678", 0, d)).toBeNull()
    expect(d.read).not.toHaveBeenCalled()
    expect(refusedTurnChunk("kimi", "session-12345678", 0, deps(null))).toBeNull()
  })
})
