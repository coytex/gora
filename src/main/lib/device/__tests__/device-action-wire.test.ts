import { describe, expect, it } from "vitest"
import { deviceActionId, deviceActionWire, isDeviceActionToolName, stampDeviceActionChunk, stampDeviceActionParts } from "../device-action-wire"

describe("device action wire", () => {
  it("recognises the tool under its MCP / ACP spellings only", () => {
    for (const name of ["device_action", "mcp__gora-life__device_action", "gora-life/device_action"]) expect(isDeviceActionToolName(name)).toBe(true)
    for (const name of ["device_actions", "my_device_action_x", "reminders", "", undefined, 5]) expect(isDeviceActionToolName(name)).toBe(false)
  })

  it("the action id is deterministic and depends on both ids", () => {
    expect(deviceActionId("r1", "t1")).toBe(deviceActionId("r1", "t1"))
    expect(deviceActionId("r1", "t1")).not.toBe(deviceActionId("r2", "t1"))
    expect(deviceActionId("r1", "t1")).not.toBe(deviceActionId("r1", "t2"))
    expect(deviceActionId("r1", "t1")).toMatch(/^da_[0-9a-f]{32}$/)
  })

  it("stamps a device_action tool-input-available chunk and tells who issued it; leaves other chunks alone", () => {
    const issued: Array<[string, string]> = []
    const chunk = { type: "tool-input-available", toolCallId: "t1", toolName: "mcp__gora-life__device_action", input: { action: "alarms.set" }, providerMetadata: { custom: { startedAt: 5 } } }
    const stamped = stampDeviceActionChunk(chunk, "r1", (r, t) => issued.push([r, t])) as typeof chunk & { providerMetadata: { custom: Record<string, unknown> } }
    expect(stamped.providerMetadata.custom).toEqual({ startedAt: 5, deviceAction: deviceActionWire("r1", "t1") })
    expect(stamped.input).toEqual({ action: "alarms.set" })
    expect(chunk.providerMetadata.custom).toEqual({ startedAt: 5 })
    expect(issued).toEqual([["r1", "t1"]])
    const other = { type: "tool-input-available", toolCallId: "t2", toolName: "reminders", input: {} }
    expect(stampDeviceActionChunk(other, "r1")).toBe(other)
    const start = { type: "tool-input-start", toolCallId: "t1", toolName: "device_action" }
    expect(stampDeviceActionChunk(start, "r1")).toBe(start)
  })

  it("stamps saved parts (static and dynamic tool parts), keeps other parts and the message when there is no device action", () => {
    const text = { type: "text", text: "hi" }
    const message = {
      id: "m", role: "assistant",
      parts: [
        text,
        { type: "tool-mcp__gora-life__device_action", toolCallId: "t1", state: "output-available", input: {}, callProviderMetadata: { custom: { startedAt: 1 } } },
        { type: "dynamic-tool", toolName: "device_action", toolCallId: "t2", state: "input-available", input: {} },
        { type: "tool-reminders", toolCallId: "t3", state: "output-available" },
      ],
    }
    const out = stampDeviceActionParts(message, "r9") as typeof message
    expect(out.parts[0]).toBe(text)
    expect(out.parts[1]).toMatchObject({ callProviderMetadata: { custom: { startedAt: 1, deviceAction: { v: 1, runId: "r9", toolCallId: "t1", actionId: deviceActionId("r9", "t1") } } } })
    expect(out.parts[2]).toMatchObject({ callProviderMetadata: { custom: { deviceAction: { runId: "r9", toolCallId: "t2" } } } })
    expect(out.parts[3]).toBe(message.parts[3])
    const plain = { id: "p", role: "assistant", parts: [text] }
    expect(stampDeviceActionParts(plain, "r9")).toBe(plain)
  })
})
