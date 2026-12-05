import { describe, expect, it } from "vitest"
import { commandEnvelopeSchema, executorCapabilitiesSchema, executorModeSchema, iosModeFields, EXECUTOR_SERVER_CAPABILITIES, iosExecArgsSchema, IOS_ACTIONS, isIosErrorCode, macOperationSchema, operationArgsSchemas, scopeSchema, scopesForOperation, STANDING_SCOPES } from "../index"

const UDID = "A1B2C3D4-0000-4000-8000-000000000001"
const command = (args: unknown, scope = "ios.simulator", op = "ios.exec") => ({
  version: 1, kind: "cmd", commandId: "cmd-AAAAAAAAAAAAAAAAAAAAAA", sessionId: "AAAAAAAAAAAAAAAAAAAAAA", sequence: 1, issuedAt: 1000, expiresAt: 2000,
  grantId: "grt-AAAAAAAAAAAAAAAAAAAAAA", agentPath: ["run"], taskId: "t", runId: "r", scope, op, args,
})

describe("ios.exec protocol", () => {
  it("is its own scope, carried by one operation", () => {
    expect(scopeSchema.safeParse("ios.simulator").success).toBe(true)
    expect(scopesForOperation("ios.exec" as never)).toEqual(["ios.simulator"])
    expect(Object.keys(operationArgsSchemas)).toContain("ios.exec")
  })
  it("is never part of standing mode: every run asks the owner", () => {
    expect(STANDING_SCOPES).not.toContain("ios.simulator")
  })
  it("accepts every typed action and nothing else", () => {
    const samples: Record<string, unknown> = {
      status: {}, list: {}, boot: { udid: UDID }, shutdown: { udid: UDID }, upload: { name: "gora-1.zip", offset: 0, content: "QUJD" }, install: { udid: UDID, name: "gora-1.zip" },
      launch: { udid: UDID, bundleId: "com.example.demo" }, openUrl: { udid: UDID, url: "myapp://x" }, screenshot: { udid: UDID }, frame: { udid: UDID }, tap: { udid: UDID, x: 1, y: 2 },
      swipe: { udid: UDID, fromX: 1, fromY: 2, toX: 3, toY: 4 }, text: { udid: UDID, text: "hi" }, key: { udid: UDID, key: "home" }, rotate: { udid: UDID, direction: "left" }, logs: { udid: UDID },
    }
    expect(Object.keys(samples).sort()).toEqual([...IOS_ACTIONS].sort())
    for (const [action, rest] of Object.entries(samples)) expect(iosExecArgsSchema.safeParse({ action, ...(rest as object) }).success, action).toBe(true)
    for (const bad of [{ action: "exec", cmd: "ls" }, { action: "boot", udid: "booted" }, { action: "install", udid: UDID, name: "../x.zip" }, { action: "tap", udid: UDID, x: 1, y: 2, extra: 1 }, { action: "key", udid: UDID, key: "power" }])
      expect(iosExecArgsSchema.safeParse(bad).success).toBe(false)
  })
  it("a command needs the iOS scope and a valid action", () => {
    expect(commandEnvelopeSchema.safeParse(command({ action: "status" })).success).toBe(true)
    expect(commandEnvelopeSchema.safeParse(command({ action: "status" }, "ui.preview")).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse(command({ action: "status" }, "terminal")).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse(command({ action: "boot" })).success).toBe(false)
    expect(commandEnvelopeSchema.safeParse(command({}, "ios.simulator", "terminal.spawn")).success).toBe(false)
  })
  it("the model cannot name ios.exec through mac_command (the server fills it from the run)", () => {
    expect(macOperationSchema.safeParse({ op: "ios.exec", args: { action: "status" } }).success).toBe(false)
  })
  it("a Mac announces support in its mode, an older one without it still parses", () => {
    const base = { kind: "executor.mode", mode: "on-request", scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: "/Users/me" }
    expect(executorModeSchema.safeParse({ ...base, iosProtocol: 1 }).success).toBe(true)
    expect(executorModeSchema.safeParse(base).success).toBe(true)
  })
  it("knows its error codes", () => {
    for (const code of ["NO_MAC", "NO_XCODE", "NO_RUNTIME", "NOT_GRANTED"]) expect(isIosErrorCode(code)).toBe(true)
    expect(isIosErrorCode("PREVIEW_FAILED")).toBe(false)
  })
})

describe('iOS in the mode message is gated on the server', () => {
  it('a Mac adds iosProtocol only on macOS and only after the server announced ios-mode', () => {
    expect(iosModeFields('darwin', [])).toEqual({})
    expect(iosModeFields('darwin', ['other'])).toEqual({})
    expect(iosModeFields('linux', ['ios-mode'])).toEqual({})
    expect(iosModeFields('darwin', ['ios-mode'])).toEqual({ iosProtocol: 1 })
  })
  it('an older server (mode schema without iosProtocol) would reject the field, so it must be absent without the announcement', () => {
    const base = { kind: 'executor.mode', mode: 'on-request', scopes: [], deadlineAt: null, vaultPaused: false, homeDirectory: '/Users/o' }
    // the old shape is what a Mac sends to a server that did not announce ios-mode; it parses
    expect(executorModeSchema.safeParse({ ...base, ...iosModeFields('darwin', []) }).success).toBe(true)
    // and the schema stays strict: nothing unknown is ever accepted from a Mac
    expect(executorModeSchema.safeParse({ ...base, somethingNew: 1 }).success).toBe(false)
  })
  it('the capabilities message is strict, and the announced name is ios-mode', () => {
    expect(EXECUTOR_SERVER_CAPABILITIES).toContain('ios-mode')
    expect(executorCapabilitiesSchema.safeParse({ kind: 'executor.capabilities', capabilities: ['ios-mode'] }).success).toBe(true)
    expect(executorCapabilitiesSchema.safeParse({ kind: 'executor.capabilities', capabilities: ['ios-mode'], extra: 1 }).success).toBe(false)
  })
})
