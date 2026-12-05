import { afterEach, describe, expect, it, vi } from "vitest"
import {
  isTerminalSubagentStatus,
  type SubagentStatus,
} from "../../../../shared/subagent-activity"
import { createSubagentActivityRegistry } from "../activity-registry"

afterEach(() => {
  vi.useRealTimers()
})

describe("subagent activity contract", () => {
  it("recognizes only final lifecycle states as terminal", () => {
    const terminal: SubagentStatus[] = ["stopped", "succeeded", "failed"]
    const active: SubagentStatus[] = [
      "queued",
      "starting",
      "running",
      "stalled",
      "stopping",
    ]
    expect(terminal.every(isTerminalSubagentStatus)).toBe(true)
    expect(active.some(isTerminalSubagentStatus)).toBe(false)
  })
})

describe("subagent activity registry", () => {
  it("marks inactivity stalled at five minutes and stops at ten", () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const controller = new AbortController()
    const registry = createSubagentActivityRegistry()
    registry.createRun({
      runId: "child-1",
      agentName: "Explore",
      provider: "cursor",
      controller,
      descriptor: {
        provider: "cursor",
        prompt: "inspect",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-1")

    vi.advanceTimersByTime(5 * 60_000)
    expect(registry.get("child-1")?.status).toBe("stalled")

    vi.advanceTimersByTime(5 * 60_000)
    expect(controller.signal.aborted).toBe(true)
    expect(registry.get("child-1")?.status).toBe("stopped")
    expect(registry.get("child-1")?.statusReason).toBe("stall-timeout")
    registry.dispose()
    vi.useRealTimers()
  })

  it("leaves a subagent alone while it waits for children of its own, and stops it once they are gone", () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const controller = new AbortController()
    const registry = createSubagentActivityRegistry()
    let childrenAlive = true
    registry.setLiveChildrenProbe((runId) => runId === "parent-child" && childrenAlive)
    registry.createRun({
      runId: "parent-child", agentName: "Explore", provider: "cursor", controller,
      descriptor: { provider: "cursor", prompt: "inspect", cwd: "/repo", mode: "agent" },
    })
    registry.start("parent-child")
    // Fifteen silent minutes of waiting for grandchildren: neither stalled nor stopped.
    vi.advanceTimersByTime(15 * 60_000)
    expect(registry.get("parent-child")?.status).toBe("running")
    expect(controller.signal.aborted).toBe(false)
    // The grandchildren finished and the parent said nothing for ten minutes: the usual rule applies again.
    childrenAlive = false
    vi.advanceTimersByTime(2_000)
    expect(controller.signal.aborted).toBe(true)
    expect(registry.get("parent-child")?.statusReason).toBe("stall-timeout")
    registry.dispose()
    vi.useRealTimers()
  })

  it("returns a stalled child to running when activity resumes", () => {
    vi.useFakeTimers()
    const registry = createSubagentActivityRegistry()
    registry.createRun({
      runId: "child-2",
      agentName: "Build",
      provider: "codex",
      controller: new AbortController(),
      descriptor: {
        provider: "codex",
        prompt: "build",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-2")
    vi.advanceTimersByTime(5 * 60_000)
    registry.append("child-2", { type: "text-delta", text: "still working" })
    expect(registry.get("child-2")?.status).toBe("running")
    registry.dispose()
  })

  it("coalesces text and preserves lifecycle events within buffer limits", () => {
    const registry = createSubagentActivityRegistry({
      maxEvents: 5,
      maxEncodedBytes: 2_048,
    })
    const controller = new AbortController()
    registry.createRun({
      runId: "child-3",
      agentName: "Test",
      provider: "claude-code",
      controller,
      descriptor: {
        provider: "claude-code",
        prompt: "test",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-3")
    registry.append("child-3", { type: "text-delta", text: "a" })
    registry.append("child-3", { type: "text-delta", text: "b" })
    registry.append("child-3", {
      type: "tool-start",
      toolCallId: "tool-1",
      toolName: "Read",
    })
    registry.append("child-3", {
      type: "tool-end",
      toolCallId: "tool-1",
      toolName: "Read",
    })
    const events = registry.get("child-3")!.events
    expect(
      events.some(
        (event) => event.type === "text-delta" && event.text === "ab",
      ),
    ).toBe(true)
    expect(events.some((event) => event.type === "tool-start")).toBe(true)
    expect(events.some((event) => event.type === "tool-end")).toBe(true)
    registry.dispose()
  })

  it("finishes a stalled child successfully through running", () => {
    vi.useFakeTimers()
    const registry = createSubagentActivityRegistry()
    registry.createRun({
      runId: "child-finish",
      agentName: "Finish",
      provider: "cursor",
      controller: new AbortController(),
      descriptor: {
        provider: "cursor",
        prompt: "finish",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-finish")
    vi.advanceTimersByTime(5 * 60_000)

    expect(registry.finish("child-finish").status).toBe("succeeded")
    registry.dispose()
  })

  it("emits starting before running", () => {
    const registry = createSubagentActivityRegistry()
    registry.createRun({
      runId: "child-start",
      agentName: "Start",
      provider: "cursor",
      controller: new AbortController(),
      descriptor: {
        provider: "cursor",
        prompt: "start",
        cwd: "/repo",
        mode: "agent",
      },
    })

    const events = registry.start("child-start").events
    expect(
      events
        .filter((event) => event.type === "status")
        .map((event) => event.status),
    ).toEqual(["starting", "running"])
    registry.dispose()
  })

  it("rejects caller-provided status events", () => {
    const registry = createSubagentActivityRegistry()
    registry.createRun({
      runId: "child-status",
      agentName: "Status",
      provider: "cursor",
      controller: new AbortController(),
      descriptor: {
        provider: "cursor",
        prompt: "status",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-status")

    expect(() =>
      registry.append("child-status", {
        type: "status",
        status: "failed",
      }),
    ).toThrow("Status events are registry-managed")
    expect(registry.get("child-status")?.status).toBe("running")
    registry.dispose()
  })

  it("strictly caps boundaries while retaining latest status and newest tools", () => {
    const registry = createSubagentActivityRegistry({
      maxEvents: 3,
      maxEncodedBytes: 2_048,
    })
    registry.createRun({
      runId: "child-cap",
      agentName: "Cap",
      provider: "cursor",
      controller: new AbortController(),
      descriptor: {
        provider: "cursor",
        prompt: "cap",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-cap")
    registry.append("child-cap", {
      type: "tool-start",
      toolCallId: "old",
      toolName: "Old",
    })
    registry.append("child-cap", {
      type: "tool-end",
      toolCallId: "old",
      toolName: "Old",
    })
    registry.append("child-cap", {
      type: "tool-start",
      toolCallId: "new",
      toolName: "New",
    })

    const events = registry.get("child-cap")!.events
    expect(events).toHaveLength(3)
    expect(
      events.some(
        (event) => event.type === "status" && event.status === "running",
      ),
    ).toBe(true)
    expect(
      events.some(
        (event) => event.type === "tool-end" && event.toolCallId === "old",
      ),
    ).toBe(true)
    expect(
      events.some(
        (event) => event.type === "tool-start" && event.toolCallId === "new",
      ),
    ).toBe(true)
    registry.dispose()
  })

  it("strictly evicts an oversized boundary to honor the byte cap", () => {
    const registry = createSubagentActivityRegistry({
      maxEvents: 10,
      maxEncodedBytes: 1,
    })
    registry.createRun({
      runId: "child-byte-cap",
      agentName: "Byte Cap",
      provider: "cursor",
      controller: new AbortController(),
      descriptor: {
        provider: "cursor",
        prompt: "byte cap",
        cwd: "/repo",
        mode: "agent",
      },
    })

    expect(registry.start("child-byte-cap").events).toEqual([])
    registry.dispose()
  })

  it("returns snapshots with isolated nested tool payloads", () => {
    const registry = createSubagentActivityRegistry()
    registry.createRun({
      runId: "child-clone",
      agentName: "Clone",
      provider: "cursor",
      controller: new AbortController(),
      descriptor: {
        provider: "cursor",
        prompt: "clone",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-clone")
    registry.append("child-clone", {
      type: "tool-start",
      toolCallId: "tool-clone",
      toolName: "Read",
      input: { nested: { value: "original" } },
    })
    registry.append("child-clone", {
      type: "tool-end",
      toolCallId: "tool-clone",
      toolName: "Read",
      output: { nested: { value: "original" } },
    })

    const first = registry.get("child-clone")!
    const tool = first.events.find((event) => event.type === "tool-start")
    if (!tool || tool.type !== "tool-start") throw new Error("missing tool")
    ;(tool.input as { nested: { value: string } }).nested.value = "mutated"
    const toolEnd = first.events.find((event) => event.type === "tool-end")
    if (!toolEnd || toolEnd.type !== "tool-end") {
      throw new Error("missing tool end")
    }
    ;(toolEnd.output as { nested: { value: string } }).nested.value = "mutated"

    const second = registry.get("child-clone")!
    const secondTool = second.events.find((event) => event.type === "tool-start")
    if (!secondTool || secondTool.type !== "tool-start") {
      throw new Error("missing tool")
    }
    expect(
      (secondTool.input as { nested: { value: string } }).nested.value,
    ).toBe("original")
    const secondToolEnd = second.events.find((event) => event.type === "tool-end")
    if (!secondToolEnd || secondToolEnd.type !== "tool-end") {
      throw new Error("missing tool end")
    }
    expect(
      (secondToolEnd.output as { nested: { value: string } }).nested.value,
    ).toBe("original")
    registry.dispose()
  })

  it("cancels an active child as stopped", () => {
    const registry = createSubagentActivityRegistry()
    const controller = new AbortController()
    registry.createRun({
      runId: "child-cancel",
      agentName: "Cancel",
      provider: "cursor",
      controller,
      descriptor: {
        provider: "cursor",
        prompt: "cancel",
        cwd: "/repo",
        mode: "agent",
      },
    })
    registry.start("child-cancel")

    expect(registry.cancel("child-cancel", "user")).toBe(true)
    expect(controller.signal.aborted).toBe(true)
    expect(registry.get("child-cancel")?.status).toBe("stopped")
    registry.dispose()
  })

  it("stops notifying a subscriber after unsubscribe", () => {
    const registry = createSubagentActivityRegistry()
    registry.createRun({
      runId: "child-subscribe",
      agentName: "Subscribe",
      provider: "cursor",
      controller: new AbortController(),
      descriptor: {
        provider: "cursor",
        prompt: "subscribe",
        cwd: "/repo",
        mode: "agent",
      },
    })
    const listener = vi.fn()
    const unsubscribe = registry.subscribe("child-subscribe", listener)
    registry.start("child-subscribe")
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
    registry.append("child-subscribe", { type: "text-delta", text: "ignored" })
    expect(listener).toHaveBeenCalledTimes(2)
    registry.dispose()
  })
})
