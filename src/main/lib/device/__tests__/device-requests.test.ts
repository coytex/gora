import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createDeviceRequestBroker } from "../device-requests"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe("device request broker", () => {
  it("resolves a waiting tool call with the phone's report by tool-call id", async () => {
    const broker = createDeviceRequestBroker()
    const waiting = broker.wait({ runId: "r1", toolCallId: "t1", action: "contacts.search", timeoutMs: 25_000 })
    expect(broker.report({ runId: "r1", toolCallId: "other", action: "contacts.search", ok: true })).toEqual({ matched: false, late: false })
    expect(broker.report({ runId: "r1", toolCallId: "t1", action: "contacts.search", ok: true, result: { contacts: [{ name: "Мама" }] } }))
      .toEqual({ matched: true, late: false })
    await expect(waiting).resolves.toMatchObject({ kind: "report", report: { ok: true, result: { contacts: [{ name: "Мама" }] } } })
  })

  it("times out, and a report after the timeout is marked late", async () => {
    const broker = createDeviceRequestBroker()
    const waiting = broker.wait({ runId: "r1", toolCallId: "t1", action: "phone.call", timeoutMs: 25_000 })
    await vi.advanceTimersByTimeAsync(25_000)
    await expect(waiting).resolves.toMatchObject({ kind: "timeout" })
    expect(broker.report({ runId: "r1", toolCallId: "t1", action: "phone.call", ok: true })).toEqual({ matched: false, late: true })
    expect(broker.pending()).toBe(0)
  })

  it("uses an early report that arrived before the tool started waiting", async () => {
    const broker = createDeviceRequestBroker()
    broker.report({ runId: "r1", toolCallId: "t9", action: "flashlight", ok: true, result: { on: true } })
    await expect(broker.wait({ runId: "r1", toolCallId: "t9", action: "flashlight", timeoutMs: 1000 })).resolves.toMatchObject({ kind: "report", report: { result: { on: true } } })
  })

  it("falls back to the oldest same-action waiter when the engine gave no call id", async () => {
    const broker = createDeviceRequestBroker()
    const first = broker.wait({ runId: "r1", action: "alarms.set", timeoutMs: 20_000 })
    const second = broker.wait({ runId: "r1", action: "alarms.set", timeoutMs: 20_000 })
    broker.report({ runId: "r1", toolCallId: "a", action: "alarms.set", ok: true, result: { hour: 7 } })
    broker.report({ runId: "r1", toolCallId: "b", action: "alarms.set", ok: false, detail: "нет разрешения" })
    await expect(first).resolves.toMatchObject({ report: { result: { hour: 7 } } })
    await expect(second).resolves.toMatchObject({ report: { ok: false } })
  })

  it("stops waiting when the run is aborted", async () => {
    const broker = createDeviceRequestBroker()
    const controller = new AbortController()
    const waiting = broker.wait({ runId: "r1", toolCallId: "t1", action: "sms.send", timeoutMs: 90_000, signal: controller.signal })
    controller.abort()
    await expect(waiting).resolves.toEqual({ kind: "aborted" })
  })

  it("binds a call to the run that issued it: another run's result is refused and buffers nothing", async () => {
    const broker = createDeviceRequestBroker()
    broker.noteIssued("r1", "t1")
    expect(broker.issuedRun("t1")).toBe("r1")
    const waiting = broker.wait({ runId: "r1", toolCallId: "t1", action: "alarms.set", timeoutMs: 20_000 })
    expect(broker.report({ runId: "r2", toolCallId: "t1", action: "alarms.set", ok: true })).toEqual({ matched: false, late: false, wrongRun: true })
    expect(broker.pending()).toBe(1)
    expect(broker.report({ runId: "r1", toolCallId: "t1", action: "alarms.set", ok: true, result: { set: true } })).toEqual({ matched: true, late: false })
    await expect(waiting).resolves.toMatchObject({ kind: "report", report: { runId: "r1", result: { set: true } } })
  })

  it("a repeated report (the phone's outbox retry) is a duplicate: no second delivery, nothing buffered for a later call", async () => {
    const broker = createDeviceRequestBroker()
    const waiting = broker.wait({ runId: "r1", toolCallId: "t1", action: "flashlight", timeoutMs: 15_000 })
    expect(broker.report({ runId: "r1", toolCallId: "t1", action: "flashlight", ok: true, result: { on: true } })).toEqual({ matched: true, late: false })
    expect(broker.report({ runId: "r1", toolCallId: "t1", action: "flashlight", ok: false, detail: "second" })).toEqual({ matched: true, late: false, duplicate: true })
    await expect(waiting).resolves.toMatchObject({ report: { ok: true } })
    // a later wait for the same call id is not answered by the duplicate
    const again = broker.wait({ runId: "r1", toolCallId: "t1", action: "flashlight", timeoutMs: 1000 })
    await vi.advanceTimersByTimeAsync(1000)
    await expect(again).resolves.toMatchObject({ kind: "timeout" })
    // early report, repeated before the tool starts waiting: delivered once
    broker.report({ runId: "r1", toolCallId: "t2", action: "dnd", ok: true })
    expect(broker.report({ runId: "r1", toolCallId: "t2", action: "dnd", ok: true })).toMatchObject({ duplicate: true })
    await expect(broker.wait({ runId: "r1", toolCallId: "t2", action: "dnd", timeoutMs: 1000 })).resolves.toMatchObject({ kind: "report" })
    const other = broker.wait({ runId: "r1", toolCallId: "t3", action: "dnd", timeoutMs: 500 })
    await vi.advanceTimersByTimeAsync(500)
    await expect(other).resolves.toMatchObject({ kind: "timeout" })
  })

  it("a late repeat of a timed-out call is still late and duplicate-safe", async () => {
    const broker = createDeviceRequestBroker()
    broker.noteIssued("r1", "t1")
    const waiting = broker.wait({ runId: "r1", toolCallId: "t1", action: "phone.call", timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(100)
    await waiting
    expect(broker.report({ runId: "r1", toolCallId: "t1", action: "phone.call", ok: true })).toEqual({ matched: false, late: true })
    expect(broker.report({ runId: "r1", toolCallId: "t1", action: "phone.call", ok: true })).toEqual({ matched: false, late: true, duplicate: true })
  })

  it("short engine ids reused by a later run: the last run to issue the id wins and its wait is answered", async () => {
    const broker = createDeviceRequestBroker()
    broker.noteIssued("run-A", "call_0")
    const first = broker.wait({ runId: "run-A", toolCallId: "call_0", action: "alarms.set", timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(100)
    await expect(first).resolves.toMatchObject({ kind: "timeout" })
    // a later run issues the same id
    broker.noteIssued("run-B", "call_0")
    expect(broker.issuedRun("call_0")).toBe("run-B")
    const second = broker.wait({ runId: "run-B", toolCallId: "call_0", action: "alarms.set", timeoutMs: 20_000 })
    // the earlier run's late report is refused without touching the later wait
    expect(broker.report({ runId: "run-A", toolCallId: "call_0", action: "alarms.set", ok: true })).toEqual({ matched: false, late: false, wrongRun: true })
    expect(broker.pending()).toBe(1)
    expect(broker.report({ runId: "run-B", toolCallId: "call_0", action: "alarms.set", ok: true, result: { set: true } })).toEqual({ matched: true, late: false })
    await expect(second).resolves.toMatchObject({ kind: "report", report: { runId: "run-B", result: { set: true } } })
  })

  it("a wait overwrites the issuer even when the registry never announced the call", async () => {
    const broker = createDeviceRequestBroker()
    broker.noteIssued("run-A", "call_1")
    const waiting = broker.wait({ runId: "run-B", toolCallId: "call_1", action: "dnd", timeoutMs: 20_000 })
    expect(broker.issuedRun("call_1")).toBe("run-B")
    broker.report({ runId: "run-B", toolCallId: "call_1", action: "dnd", ok: true })
    await expect(waiting).resolves.toMatchObject({ kind: "report" })
  })
})
