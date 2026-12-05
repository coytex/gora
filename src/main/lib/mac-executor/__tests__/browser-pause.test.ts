import { afterEach, describe, expect, it } from "vitest"
import { generateEd25519KeyPair, grantSchema, signRecord, type CommandEnvelope } from "../../../../shared/executor-protocol"
import { BrowserCapability, type ExecutorBrowserPane } from "../capabilities/browser"
import { GrantStore } from "../grant-store"

const stores: GrantStore[] = []
afterEach(() => { for (const store of stores.splice(0)) store.close() })
function fixture(createPane: () => Promise<ExecutorBrowserPane>) {
  const now = Date.now(), token = Buffer.alloc(16, 7).toString("base64url"), keys = generateEd25519KeyPair()
  const grant = grantSchema.parse(signRecord({ version: 1, kind: "grant", grantId: `grt-${token}`, requestId: `req-${token}`, requestHash: Buffer.alloc(32).toString("base64url"), serverId: "srv", profileId: "profile", deviceId: "mac", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat", lineageRoot: ["run"], scopes: ["ui.browser"], approvalId: `apr-${token}`, approvalKind: "in-app", issuedAt: now, deadlineAt: now + 900000, durationMs: 900000, endsWithTask: true, nonce: token }, keys.privateKey, "mac"))
  const grants = new GrantStore({ autoStartTimers: false }); stores.push(grants); grants.approve(grant, token)
  const browser = new BrowserCapability({ grants, createPane })
  let next = 0
  const execute = (op: string, args = {}) => browser.execute({ version: 1, kind: "cmd", commandId: `command-${++next}`, grantId: grant.grantId, sessionId: token, taskId: "task", runId: "run", agentPath: ["run"], scope: "ui.browser", op, args } as CommandEnvelope, { scopes: ["ui.browser"] })
  return { browser, execute }
}
const handoff = { grantId: "owner-ui", commandId: "handoff" }
function pane(overrides: Partial<ExecutorBrowserPane> = {}): ExecutorBrowserPane {
  return { navigate: async () => ({}), click: async () => ({}), type: async () => ({}), screenshot: async () => "benign-frame", close() {}, ...overrides }
}

describe("browser owner handoff retirement", () => {
  it("never returns an old in-flight frame after pause and resume", async () => {
    const entered = Promise.withResolvers<void>(), result = Promise.withResolvers<string>()
    let closed = false
    const f = fixture(async () => pane({ screenshot: async () => { entered.resolve(); return result.promise }, close: () => { closed = true } }))
    const old = f.execute("browser.screenshot")
    await entered.promise
    await f.browser.pause(handoff)
    await f.browser.resume({ ...handoff, resumeAllowed: true })
    result.resolve("late-frame")
    expect(await old).toEqual({ ok: false, code: "ABORTED" })
    expect(closed).toBe(true)
  })

  it("retires delayed pane creation and admits fresh post-resume input", async () => {
    const entered = Promise.withResolvers<void>(), acquired = Promise.withResolvers<ExecutorBrowserPane>()
    let oldClicks = 0, oldClosed = false, creates = 0, freshClicks = 0
    const f = fixture(async () => {
      if (++creates === 1) { entered.resolve(); return acquired.promise }
      return pane({ click: async () => { freshClicks++; return { clicked: true } } })
    })
    const old = f.execute("browser.click", { selector: "button" })
    await entered.promise
    await f.browser.pause(handoff)
    await f.browser.resume({ ...handoff, resumeAllowed: true })
    acquired.resolve(pane({ click: async () => { oldClicks++ }, close: () => { oldClosed = true } }))
    expect(await old).toEqual({ ok: false, code: "ABORTED" })
    expect(oldClicks).toBe(0)
    expect(oldClosed).toBe(true)
    expect(await f.execute("browser.click", { selector: "button" })).toMatchObject({ ok: true })
    expect(freshClicks).toBe(1)
  })

  it("closes held native pane work on handoff and keeps its result cancelled", async () => {
    const entered = Promise.withResolvers<void>(), input = Promise.withResolvers<unknown>()
    let closed = false
    const f = fixture(async () => pane({ type: async () => { entered.resolve(); return input.promise }, close: () => { closed = true; input.reject(new Error("pane closed")) } }))
    const old = f.execute("browser.type", { selector: "textarea", text: "benign text" })
    await entered.promise
    await f.browser.pause(handoff)
    await f.browser.resume({ ...handoff, resumeAllowed: true })
    expect(await old).toEqual({ ok: false, code: "ABORTED" })
    expect(closed).toBe(true)
  })

  it("does not resume while another owner handoff still owns a pause", async () => {
    const f = fixture(async () => pane())
    await f.browser.pause(handoff)
    await f.browser.pause({ ...handoff, commandId: "second" })
    await f.browser.resume({ ...handoff, resumeAllowed: true })
    expect(await f.execute("browser.screenshot")).toMatchObject({ ok: false, code: "OWNER_HANDOFF" })
    await f.browser.resume({ ...handoff, commandId: "second", resumeAllowed: true })
    expect(await f.execute("browser.screenshot")).toMatchObject({ ok: true })
  })
})
