import { describe, expect, it, vi } from "vitest"
import { createPrivateCodexDiagnostics, privateCodexFailure, getPrivateCodexFailureDiagnostic, PRIVATE_STDERR_SCAN_LIMIT } from "./provider-diagnostics"

describe("bounded private diagnostic classifier", () => {
  it("bounds native error-item hints, preserves the first rejected kind and wipes owned scan bytes", () => {
    const tracker = createPrivateCodexDiagnostics()
    const sentinel = "PRIVATE_ITEM_ERROR_SENTINEL"
    const message = "x".repeat(PRIVATE_STDERR_SCAN_LIMIT) + ` model rerouted: ${sentinel} authentication failed`
    const from = Buffer.from
    let owned: Buffer | undefined
    const spy = vi.spyOn(Buffer, "from").mockImplementation(((value: unknown, ...args: unknown[]) => {
      const bytes = (from as (...values: unknown[]) => Buffer)(value, ...args)
      if (typeof value === "string" && value === message.slice(0, PRIVATE_STDERR_SCAN_LIMIT)) owned = bytes
      return bytes
    }) as typeof Buffer.from)
    try {
      tracker.rejectedItem("error", message)
      tracker.rejectedItem(sentinel, `model rerouted: ${sentinel}`)
      const result = tracker.finish(null, "SIGTERM", false, false, false)
      expect(result).toMatchObject({ version: 2, rejectedItemType: "error", itemErrorTruncated: true, itemErrorHint: "unknown", itemErrorAuthentication: false, itemErrorModel: false, itemErrorModelRerouted: false })
      expect(result.itemErrorBytes).toBe(Buffer.byteLength(message))
      expect(owned).toBeDefined()
      expect(owned!.every(value => value === 0)).toBe(true)
      expect(JSON.stringify(result)).not.toContain(sentinel)
    } finally { tracker.dispose(); spy.mockRestore() }
  })

  it.each(["command_execution", "file_change", "mcp_tool_call", "collab_tool_call", "web_search", "todo_list", "error", "unknown"])(
    "retains only the finite rejected %s item name", (kind) => {
      const tracker = createPrivateCodexDiagnostics()
      tracker.rejectedItem(kind, undefined)
      const result = tracker.finish(null, "SIGTERM", false, false, false)
      expect(result.rejectedItemType).toBe(kind)
      expect(result.itemErrorBytes).toBe(0)
    },
  )

  it("wipes its owned string conversion without modifying a borrowed stderr buffer", () => {
    const sentinel = "PRIVATE_OWNED_DIAGNOSTIC_BUFFER"
    const tracker = createPrivateCodexDiagnostics(), borrowed = Buffer.from(sentinel)
    const from = Buffer.from
    let owned: Buffer | undefined
    const spy = vi.spyOn(Buffer, "from").mockImplementation(((value: unknown, ...args: unknown[]) => {
      const bytes = (from as (...values: unknown[]) => Buffer)(value, ...args)
      if (value === sentinel) owned = bytes
      return bytes
    }) as typeof Buffer.from)
    try {
      tracker.stderr(sentinel)
      expect(owned).toBeDefined()
      expect(owned!.every(value => value === 0)).toBe(true)
      tracker.stderr(borrowed)
      expect(borrowed.toString()).toBe(sentinel)
    } finally { tracker.dispose(); spy.mockRestore() }
  })

  it("recognizes split stderr markers, keeps ambiguity and retains no secret strings", () => {
    const tracker = createPrivateCodexDiagnostics()
    tracker.stderr(Buffer.from("authentic"))
    tracker.stderr(Buffer.from("ation failed SECRET_DIAGNOSTIC_CANARY"))
    tracker.stderr(Buffer.from(" unsupported model"))
    const record = tracker.finish(2, null, false, false, false)
    expect(record).toMatchObject({ stderrAuthentication: true, stderrModel: true, stderrHint: "ambiguous", hintEvidence: "conflicting-patterns" })
    expect(JSON.stringify(record)).not.toContain("SECRET_DIAGNOSTIC_CANARY")
    tracker.stderr(Buffer.from("network"))
    expect(tracker.finish(2, null, false, false, false).stderrNetwork).toBe(false)
  })
  it("caps scans, saturates counters, and normalizes every arbitrary enum input", () => {
    const tracker = createPrivateCodexDiagnostics()
    tracker.stderr(Buffer.alloc(PRIVATE_STDERR_SCAN_LIMIT, 120))
    tracker.stderr(Buffer.from("authentication failed SECRET_DIAGNOSTIC_CANARY"))
    tracker.nativeErrorMessage("x".repeat(PRIVATE_STDERR_SCAN_LIMIT) + "unsupported model SECRET_DIAGNOSTIC_CANARY")
    tracker.stdout(Number.MAX_SAFE_INTEGER)
    tracker.stdout(Number.MAX_SAFE_INTEGER)
    tracker.spawnError({ code: "SECRET_DIAGNOSTIC_CANARY", path: "SECRET_DIAGNOSTIC_CANARY" })
    const record = tracker.finish(-2, "SECRET_DIAGNOSTIC_CANARY", false, false, false)
    expect(record).toMatchObject({ stdoutBytes: 0x7fffffff, stderrTruncated: true, stderrHint: "unknown", stderrAuthentication: false,
      nativeErrorTruncated: true, nativeErrorModel: false, exitCode: -1, signal: "other", spawnErrno: "other" })
    expect(Object.values(record).every(value => typeof value === "boolean" || typeof value === "string" || (typeof value === "number" && Number.isFinite(value)))).toBe(true)
    expect(JSON.stringify(record)).not.toContain("SECRET_DIAGNOSTIC_CANARY")
  })
  it("isolates diagnostic collection/cleanup failure from the original public provider error", () => {
    const tracker = { finish() { throw new Error("SECRET_DIAGNOSTIC_CANARY") }, dispose() { throw new Error("SECRET_DIAGNOSTIC_CANARY") } }
    const error = privateCodexFailure("PRIVATE_PROVIDER_FAILED", tracker as unknown as ReturnType<typeof createPrivateCodexDiagnostics>,
      { code: 2, signal: null, completed: false, finalPresent: false, aborted: false })
    expect(error.message).toBe("PRIVATE_PROVIDER_FAILED")
    expect(getPrivateCodexFailureDiagnostic(error)).toBeNull()
    expect(Object.keys(error)).toEqual([])
    expect(JSON.stringify(error)).not.toContain("SECRET_DIAGNOSTIC_CANARY")
  })
})
