import { describe, expect, it } from "vitest"
import {
  createPrivateToolResultRedactor,
  admitPrivateDisclosureExecution,
  privateDisclosureExecutionAdmitted,
} from "./private-tool-results"
import { createRunSink } from "./sink"
import Database from "better-sqlite3"
describe("private disclosure persistence boundary", () => {
  it("redacts canaries before actual SQLite run-event persistence and viewer replay", () => {
    const db = new Database(":memory:")
    db.exec(
      "CREATE TABLE run_events(seq INTEGER PRIMARY KEY,payload TEXT NOT NULL)",
    )
    let seq = 0
    const delivered: unknown[] = []
    const sink = createRunSink({
      persist: (chunk) => {
        db.prepare("INSERT INTO run_events(seq,payload) VALUES(?,?)").run(
          ++seq,
          JSON.stringify(chunk),
        )
        return seq
      },
      deliver: (_seq, chunk) => delivered.push(chunk),
    })
    const canary = "PRIVATE_CANARY_4906cda7",
      toolCallId = "private-tool"
    sink.emit({
      type: "tool-input-available",
      toolCallId,
      toolName: "mcp__gora-subagents__vault_disclosed_read",
      input: { receiptId: "receipt", versionId: "version" },
    })
    sink.emit({
      type: "tool-output-available",
      toolCallId,
      output: { content: [{ type: "text", text: canary }] },
    })
    sink.close()
    expect(
      JSON.stringify(db.prepare("SELECT * FROM run_events").all()),
    ).not.toContain(canary)
    expect(JSON.stringify(delivered)).not.toContain(canary)
    expect(JSON.stringify(delivered)).toContain("privateDisclosureRedacted")
    db.close()
  })
  it("requires a proved ephemeral engine before private delivery and never infers it from provider/model names", () => {
    expect(privateDisclosureExecutionAdmitted("r", "claude-code")).toBe(false)
    expect(() =>
      admitPrivateDisclosureExecution({
        runId: "r",
        providerId: "claude-code",
        mode: "claude-no-session-persistence",
        proofId: "native-canary-proof",
        redactsGoraPersistence: true,
        attestation: {
          proofId: "native-canary-proof",
          providerId: "claude-code",
          mode: "claude-no-session-persistence",
          modelId: "invented",
          fingerprint: "invented",
          testedAt: Date.now(),
          scannedRoots: ["/tmp/invented"],
          checkedFiles: 0,
        },
      }),
    ).toThrow("PRIVATE_DISCLOSURE_UNSUPPORTED")
    expect(privateDisclosureExecutionAdmitted("r", "claude-code")).toBe(false)
    expect(privateDisclosureExecutionAdmitted("r", "codex")).toBe(false)
    expect(privateDisclosureExecutionAdmitted("r", "claude-code")).toBe(false)
  })
  it("sanitizes private tool errors as well as output while preserving ordinary tool output", () => {
    const redact = createPrivateToolResultRedactor()
    redact({
      type: "tool-input-start",
      toolCallId: "p",
      toolName: "vault_disclosed_read",
    })
    expect(
      redact({
        type: "tool-output-error",
        toolCallId: "p",
        errorText: "private detail",
      }),
    ).toEqual({
      type: "tool-output-error",
      toolCallId: "p",
      errorText: "Private disclosure tool failed; details withheld",
    })
    expect(
      redact({
        type: "tool-output-available",
        toolCallId: "ordinary",
        output: "ordinary",
      }),
    ).toMatchObject({ output: "ordinary" })
  })
})
