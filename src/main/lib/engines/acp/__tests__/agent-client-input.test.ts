/**
 * A permission request carries the input of the call it is about. The secret guard, the plugin hooks and the owner-choice reader
 * all judge that input, even when no earlier notification brought one.
 */
import { describe, expect, it, vi } from "vitest"

const guard = vi.hoisted(() => ({ inputs: [] as unknown[] }))
vi.mock("../../../secrets/acp-guard", () => ({
  acpToolDenyReason: (_subChat: string, input: unknown) => {
    guard.inputs.push(input)
    const command = (input as { command?: string } | undefined)?.command
    return command?.includes(".env") ? "reads a secret file" : null
  },
}))

import { createAcpHookGate, createHookSession } from "../../../gora-plugins/hooks/session"
import type { HookDef } from "../../../gora-plugins/hooks/types"
import { answerPermission } from "../agent-client"

const options = [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Reject" }]
const request = (rawInput: unknown, id = "t1", title = "Run") => ({ toolCall: { toolCallId: id, title, kind: "execute", ...(rawInput === undefined ? {} : { rawInput }) }, options }) as never
const hook = (command: string, condition?: string): HookDef => ({ plugin: "mp:kit", root: "/", event: "PreToolUse", matcher: "", command, timeout: 10, ...(condition ? { condition } : {}) })
const stateWith = (defs: HookDef[], stored: Array<[string, unknown]> = []) => {
  const session = createHookSession({ engine: "kimi", sessionId: "s", cwd: process.cwd(), projectDir: process.cwd(), enabled: true, load: async () => defs, env: { PATH: process.env.PATH }, report: () => undefined })
  return { turn: { subChatId: "sub", emit: () => undefined, cancelled: false, hooks: createAcpHookGate(session) }, toolInputs: new Map(stored) } as never
}
const rejected = { outcome: { outcome: "selected", optionId: "no" } }
const approved = { outcome: { outcome: "selected", optionId: "yes" } }

describe("the permission request's own input", () => {
  it("is what a hook with an `if` condition judges, with no earlier notification: it blocks `rm *` and lets `ls` through", async () => {
    const state = stateWith([hook("echo 'no rm' >&2; exit 2", "Bash(rm *)")])
    expect(await answerPermission(state, request({ command: "rm -rf build" }))).toEqual(rejected)
    expect(await answerPermission(state, request({ command: "ls" }, "t2"))).toEqual(approved)
  })

  it("is what the secret guard sees", async () => {
    guard.inputs = []
    expect(await answerPermission(stateWith([]), request({ command: "cat .env" }))).toEqual(rejected)
    expect(guard.inputs).toEqual([{ command: "cat .env" }])
    expect(await answerPermission(stateWith([]), request({ command: "echo hi" }, "t3"))).toEqual(approved)
  })

  it("wins over an input stored from an earlier update, and the stored one is the fallback when the request carries none", async () => {
    const stored: Array<[string, unknown]> = [["t4", { command: "ls" }]]
    const state = stateWith([hook("echo 'no rm' >&2; exit 2", "Bash(rm *)")], stored)
    expect(await answerPermission(state, request({ command: "rm -rf /" }, "t4"))).toEqual(rejected)
    const fallback = stateWith([hook("echo 'no rm' >&2; exit 2", "Bash(rm *)")], [["t5", { command: "rm -rf x" }]])
    expect(await answerPermission(fallback, request(undefined, "t5"))).toEqual(rejected)
    guard.inputs = []
    await answerPermission(stateWith([], [["t6", { command: "from-update" }]]), request(undefined, "t6"))
    expect(guard.inputs).toEqual([{ command: "from-update" }])
  })
})
