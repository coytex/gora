import { describe, expect, it } from "vitest"
import { createPrivateCodexDiagnostics, privateCodexFailure } from "../main/lib/private-execution/provider-diagnostics"

const sentinel = "PRIVATE_DIAGNOSTIC_OWNER_SENTINEL"
function failure() {
  const tracker = createPrivateCodexDiagnostics()
  tracker.stderr(Buffer.from(`authentication failed ${sentinel}`))
  const error = privateCodexFailure("PRIVATE_PROVIDER_FAILED", tracker,
    { code: 1, signal: null, completed: false, finalPresent: false, aborted: false })
  Object.defineProperty(error, "cause", { value: { privateText: sentinel }, enumerable: true })
  return error
}

describe("trusted private attestation failure reporting", () => {
  it("reports only finite diagnostic metadata and preserves the exact provider rejection", async () => {
    const { observePrivateAttestation } = await import("./private-execution-diagnostics")
    const error = failure(), lines: string[] = []
    await expect(observePrivateAttestation(Promise.reject(error), line => { lines.push(line) })).rejects.toBe(error)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[private-execution:codex-failure\] /)
    expect(lines[0]).not.toContain(sentinel)
    const metadata = JSON.parse(lines[0].slice(lines[0].indexOf(" ") + 1))
    expect(metadata.stderrAuthentication).toBe(true)
    expect(Object.values(metadata).every(value => typeof value === "boolean" || typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value)))).toBe(true)
  })

  it("preserves rejection even when the trusted reporter throws", async () => {
    const { observePrivateAttestation } = await import("./private-execution-diagnostics")
    const error = failure()
    await expect(observePrivateAttestation(Promise.reject(error), () => { throw new Error(sentinel) })).rejects.toBe(error)
  })

  it("never reports a successful private result or an unrelated error", async () => {
    const { observePrivateAttestation } = await import("./private-execution-diagnostics")
    const result = { privateText: sentinel }, unrelated = new Error(sentinel)
    let calls = 0
    const report = () => { calls++; throw new Error("Reporter must not be reached") }
    await expect(observePrivateAttestation(Promise.resolve(result), report)).resolves.toBe(result)
    await expect(observePrivateAttestation(Promise.reject(unrelated), report)).rejects.toBe(unrelated)
    expect(calls).toBe(0)
  })
})
