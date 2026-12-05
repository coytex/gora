import { afterEach, describe, expect, it, vi } from "vitest"
import { BrowserCapability } from "../capabilities/browser"
import { UiCapability } from "../capabilities/ui"

const command = (op: string, args: unknown = {}) => ({ kind: "cmd", version: 1, commandId: "cmd-one", grantId: "grt-one", taskId: "task", runId: "run", sessionId: "session", agentPath: ["run", "agent"], scope: op.startsWith("browser") ? "ui.browser" : "ui.app", op, args }) as any
const scope = { scopes: ["ui.browser", "ui.app"], uiTargets: [{ bundleId: "com.example.Editor" }] } as any
const grants = () => { let active = true; const work: any[] = []; return { work, stop: () => { active = false }, getStatus: () => active ? { ok: true, grant: { sessionId: "session", grant: { taskId: "task", runId: "run", lineageRoot: ["run", "agent"], scopes: scope.scopes, uiTargets: scope.uiTargets } } } : { ok: false, code: "GRANT_REVOKED" }, registerOwnedWork: (_id: string, w: any) => { work.push(w); return () => {} } } }
afterEach(() => vi.useRealTimers())
describe("executor UI boundary", () => {
  it.each(["stop", "pause-resume", "revoke"])("retires an in-flight frame irreversibly on %s", async ending => {
    vi.useFakeTimers()
    let release!: () => void, entered!: () => void, captures = 0
    const wait = new Promise<void>(r => { release = r }), entering = new Promise<void>(r => { entered = r }), emitScreen = vi.fn(), store = grants()
    const ui = new UiCapability({ grants: store as any, permissions: { check: () => true }, native: { windows: async () => [{ id: 1, bundleId: "com.example.Editor", x: 0, y: 0, width: 100, height: 100 }], click: async () => {}, screenshot: async () => { if (++captures === 2) { entered(); await wait }; return { bytes: Buffer.from("sensitive-late-frame"), width: 100, height: 100 } } } })
    const started: any = await ui.execute(command("ui.stream.start", { bundleId: "com.example.Editor" }), scope, { signal: new AbortController().signal, emit: () => {}, emitScreen })
    const tick = vi.advanceTimersByTimeAsync(500); await entering
    if (ending === "stop") await ui.execute(command("ui.stream.stop", { bundleId: "com.example.Editor", streamId: started.data.streamId }), scope)
    else if (ending === "pause-resume") { await ui.pause({ grantId: "owner", commandId: "handoff" }); await ui.resume({ grantId: "owner", commandId: "handoff", resumeAllowed: true }) }
    else { store.stop(); for (const work of store.work) await work.stop() }
    release(); await tick
    expect(emitScreen).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1000); expect(emitScreen).toHaveBeenCalledTimes(1)
  })
  it("confines browser navigation to its isolated pane and destroys it on local revoke", async () => {
    const store = grants(), navigate = vi.fn(async () => ({})), close = vi.fn(), browser = new BrowserCapability({ grants: store as any, createPane: async () => ({ navigate, click: async () => ({}), type: async () => ({}), screenshot: async () => "png", close }) })
    expect(await browser.execute(command("browser.navigate", { url: "file:///Users/owner/secret" }), scope)).toMatchObject({ ok: false })
    expect(navigate).not.toHaveBeenCalled()
    expect(await browser.execute(command("browser.navigate", { url: "https://example.com" }), scope)).toMatchObject({ ok: true })
    store.stop(); await store.work[0].stop()
    expect(close).toHaveBeenCalledOnce()
    expect(await browser.execute(command("browser.screenshot"), scope)).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
  })
  it("rejects non-target and system-permission windows before synthesizing input", async () => {
    const click = vi.fn(async () => {}), native = { windows: async () => [{ id: 1, bundleId: "com.example.Editor", x: 10, y: 10, width: 100, height: 100 }], click, screenshot: async () => ({ bytes: Buffer.from("png"), width: 100, height: 100 }) }
    const ui = new UiCapability({ grants: grants() as any, native, permissions: { check: () => true } })
    expect(await ui.execute(command("ui.click", { bundleId: "com.apple.systempreferences", x: 20, y: 20 }), scope)).toMatchObject({ ok: false })
    expect(await ui.execute(command("ui.click", { bundleId: "com.example.Editor", x: 500, y: 20 }), scope)).toMatchObject({ ok: false })
    expect(click).not.toHaveBeenCalled()
    expect(await ui.execute(command("ui.click", { bundleId: "com.example.Editor", x: 20, y: 20 }), scope)).toMatchObject({ ok: true })
    expect(click).toHaveBeenCalledOnce()
  })
  it("pauses screen and input during native owner handoff", async () => {
    const click = vi.fn(async () => {}), ui = new UiCapability({ grants: grants() as any, permissions: { check: () => true }, native: { windows: async () => [{ id: 1, bundleId: "com.example.Editor", x: 0, y: 0, width: 100, height: 100 }], click, screenshot: async () => ({ bytes: Buffer.from("png"), width: 100, height: 100 }) } })
    await ui.pause({ grantId: "grt-one", commandId: "install-one" })
    expect(await ui.execute(command("ui.click", { bundleId: "com.example.Editor", x: 20, y: 20 }), scope)).toMatchObject({ ok: false })
    expect(click).not.toHaveBeenCalled()
    await ui.resume({ grantId: "grt-one", commandId: "install-one", resumeAllowed: true })
    expect(await ui.execute(command("ui.click", { bundleId: "com.example.Editor", x: 20, y: 20 }), scope)).toMatchObject({ ok: true })
  })
  it.each([ ["ui.move", { x: 20, y: 20 }], ["ui.scroll", { x: 20, y: 20, deltaX: 0, deltaY: 5 }], ["ui.type", { text: "A benign note" }], ["ui.key", { key: "return" }], ["ui.inspect", {}] ])("binds %s to the approved target and nonprompting permission check", async (op, args) => {
    const input = vi.fn(async (_window: unknown, _action: unknown) => ({ result: true })), native = { windows: async () => [{ id: 1, bundleId: "com.example.Editor", x: 0, y: 0, width: 100, height: 100 }], click: async () => {}, input, screenshot: async () => ({ bytes: Buffer.from("png"), width: 100, height: 100 }) }, permission = { check: () => false }, ui = new UiCapability({ grants: grants() as any, permissions: permission, native })
    expect(await ui.execute(command(String(op), { ...args, bundleId: "com.example.Editor" }), scope)).toMatchObject({ ok: false, code: "PERMISSION_MISSING" })
    expect(input).not.toHaveBeenCalled(); permission.check = () => true
    expect(await ui.execute(command(String(op), { ...args, bundleId: "com.example.Editor" }), scope)).toMatchObject({ ok: true })
    expect(input.mock.calls[0][0]).toMatchObject({ id: 1, bundleId: "com.example.Editor" })
  })
  it("stops an ongoing screen stream on local handoff and never emits more frames", async () => {
    vi.useFakeTimers()
    const emitScreen = vi.fn(), store = grants(), ui = new UiCapability({ grants: store as any, permissions: { check: () => true }, native: { windows: async () => [{ id: 1, bundleId: "com.example.Editor", x: 0, y: 0, width: 100, height: 100 }], click: async () => {}, screenshot: async () => ({ bytes: Buffer.from("png"), width: 100, height: 100 }) } })
    expect(await ui.execute(command("ui.stream.start", { bundleId: "com.example.Editor" }), scope, { signal: new AbortController().signal, emit: () => {}, emitScreen })).toMatchObject({ ok: true })
    expect(emitScreen).toHaveBeenCalledOnce()
    await ui.pause({ grantId: "grt-one", commandId: "native-prompt" }); await vi.advanceTimersByTimeAsync(5000)
    expect(emitScreen).toHaveBeenCalledOnce()
  })
})
