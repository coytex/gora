import Database from "better-sqlite3"
import { describe, expect, it } from "vitest"
import { rebuildAnswerFromRunEvents } from "../interrupted-turn"

describe("rebuildAnswerFromRunEvents", () => {
  it("copies parentToolCallId onto a subagent tool part", () => {
    const db = new Database(":memory:")
    db.exec("CREATE TABLE run_events (run_id TEXT, seq INTEGER, payload TEXT)")
    const ins = db.prepare("INSERT INTO run_events VALUES (?, ?, ?)")
    const chunks = [
      { type: "tool-input-start", toolCallId: "a", toolName: "Bash", providerMetadata: { custom: { parentToolCallId: "task1" } } },
      { type: "tool-input-available", toolCallId: "a", toolName: "Bash", input: {}, providerMetadata: { custom: { parentToolCallId: "task1" } } },
      { type: "tool-input-available", toolCallId: "b", toolName: "Read", input: {} },
    ]
    chunks.forEach((c, i) => ins.run("r", i, JSON.stringify(c)))
    const msg = rebuildAnswerFromRunEvents(db, "r")!
    expect((msg.parts[0] as any).parentToolCallId).toBe("task1")
    expect(msg.parts[1]).not.toHaveProperty("parentToolCallId")
  })

  it("copies parentToolCallId when only tool-input-available carries it", () => {
    const db = new Database(":memory:")
    db.exec("CREATE TABLE run_events (run_id TEXT, seq INTEGER, payload TEXT)")
    const ins = db.prepare("INSERT INTO run_events VALUES (?, ?, ?)")
    const chunks = [
      { type: "tool-input-start", toolCallId: "a", toolName: "Bash" },
      { type: "tool-input-available", toolCallId: "a", toolName: "Bash", input: {}, providerMetadata: { custom: { parentToolCallId: "task1" } } },
    ]
    chunks.forEach((c, i) => ins.run("r", i, JSON.stringify(c)))
    const msg = rebuildAnswerFromRunEvents(db, "r")!
    expect((msg.parts[0] as any).parentToolCallId).toBe("task1")
  })

  it("replays Claude's reasoning parts in order and keeps the live phase out of the stored metadata", () => {
    const db = new Database(":memory:")
    db.exec("CREATE TABLE run_events (run_id TEXT, seq INTEGER, payload TEXT)")
    const ins = db.prepare("INSERT INTO run_events VALUES (?, ?, ?)")
    const chunks = [
      { type: "message-metadata", messageMetadata: { phase: "request" } },
      { type: "reasoning-start", id: "reasoning-x-1" },
      { type: "reasoning-delta", id: "reasoning-x-1", delta: "Plan " },
      { type: "reasoning-delta", id: "reasoning-x-1", delta: "it" },
      { type: "reasoning-end", id: "reasoning-x-1" },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "Hi" },
    ]
    chunks.forEach((c, i) => ins.run("r", i, JSON.stringify(c)))
    const msg = rebuildAnswerFromRunEvents(db, "r")!
    expect(msg.parts.map((p: any) => `${p.type}:${p.text}`)).toEqual(["reasoning:Plan it", "text:Hi"])
    expect(JSON.stringify(msg.metadata ?? {})).not.toContain("phase")
  })

  it("stamps a device_action tool part with the run and action id", () => {
    const db = new Database(":memory:")
    db.exec("CREATE TABLE run_events (run_id TEXT, seq INTEGER, payload TEXT)")
    const ins = db.prepare("INSERT INTO run_events VALUES (?, ?, ?)")
    const chunks = [
      { type: "tool-input-start", toolCallId: "a", toolName: "mcp__gora-life__device_action" },
      { type: "tool-input-available", toolCallId: "a", toolName: "mcp__gora-life__device_action", input: { action: "alarms.list" } },
      { type: "tool-input-available", toolCallId: "b", toolName: "Read", input: {} },
    ]
    chunks.forEach((c, i) => ins.run("run-7", i, JSON.stringify(c)))
    const msg = rebuildAnswerFromRunEvents(db, "run-7")!
    expect((msg.parts[0] as any).callProviderMetadata.custom.deviceAction).toMatchObject({ v: 1, runId: "run-7", toolCallId: "a" })
    expect(msg.parts[1]).not.toHaveProperty("callProviderMetadata")
  })
})
