import { beforeEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ refs: [] as any[], refIndex: 0, effects: [] as any[], effectIndex: 0, pending: [] as Array<() => void>, target: { kind: "server", status: "connected" } as any, resync: undefined as undefined | (() => void), changed: undefined as undefined | ((event: any) => void), messages: undefined as undefined | ((event: any) => void), refresh: undefined as undefined | (() => void), reattach: vi.fn() }))
vi.mock("react", () => ({
  useRef: (value: unknown) => { const i = f.refIndex++; return f.refs[i] ??= { current: value } },
  useEffect: (effect: () => (() => void) | void, deps: unknown[]) => {
    const i = f.effectIndex++, prior = f.effects[i]
    if (!prior || deps.some((value, n) => !Object.is(value, prior.deps[n]))) {
      f.effects[i] = { deps, cleanup: prior?.cleanup }
      f.pending.push(() => { prior?.cleanup?.(); f.effects[i].cleanup = effect() })
    }
  },
}))
vi.mock("../../../lib/runtime-target", () => ({ useRuntimeTarget: () => ({ target: f.target }) }))
vi.mock("../lib/run-replay", () => ({ reattachLiveRuns: () => f.reattach() }))
import { useRunResume, type UseRunResumeParams } from "./use-run-resume"

function mount(values: Partial<UseRunResumeParams> = {}) {
  const resume = vi.fn()
  let params: UseRunResumeParams = { subChatId: "first-chat", status: "ready", streamId: null, messagesCount: 1, lastMessageRole: "user", resumeStream: resume, ...values }
  const render = (next: Partial<UseRunResumeParams> = {}) => {
    params = { ...params, ...next }; f.refIndex = 0; f.effectIndex = 0; f.pending = []
    useRunResume(params); for (const effect of f.pending) effect()
  }
  render()
  return { resume, render }
}
beforeEach(() => {
  f.refs = []; f.effects = []; f.refIndex = 0; f.effectIndex = 0; f.pending = []; f.target = { kind: "server", status: "connected" }; f.resync = undefined; f.reattach.mockClear()
  f.changed = undefined; f.messages = undefined; f.refresh = undefined
  vi.stubGlobal("window", {
    addEventListener: (_name: string, handler: () => void) => { f.refresh = handler },
    removeEventListener: () => { f.refresh = undefined },
    desktopApi: {
    onChatMessagesChanged: (handler: (event: any) => void) => { f.messages = handler; return () => { f.messages = undefined } },
    onRuntimeEventsResync: (handler: () => void) => { f.resync = handler; return () => { f.resync = undefined } },
    onRunStatusChanged: (handler: (event: any) => void) => { f.changed = handler; return () => { f.changed = undefined } },
  } })
})
describe("durable run viewer resume", () => {
  it("looks at the stored transcript when another client or channel wrote into this chat", () => {
    const { resume } = mount({ messagesCount: 2, lastMessageRole: "assistant" })
    expect(resume).not.toHaveBeenCalled()
    f.messages?.({ subChatId: "other-chat", chatId: "c", revision: 3 })
    expect(resume).not.toHaveBeenCalled()
    f.messages?.({ subChatId: "first-chat", chatId: "c", revision: 3 })
    expect(resume).toHaveBeenCalledOnce()
  })
  it("never competes with this window's own stream, and looks again when the window is back on screen", () => {
    const streaming = mount({ messagesCount: 2, lastMessageRole: "assistant", status: "streaming" })
    f.messages?.({ subChatId: "first-chat", chatId: "c", revision: 3 })
    f.refresh?.()
    expect(streaming.resume).not.toHaveBeenCalled()
    f.refs = []; f.effects = []
    const idle = mount({ messagesCount: 2, lastMessageRole: "assistant" })
    f.refresh?.()
    expect(idle.resume).toHaveBeenCalledOnce()
  })
  it("remembers a change that arrived while streaming and looks again once the stream ends", () => {
    const { resume, render } = mount({ messagesCount: 2, lastMessageRole: "assistant", status: "streaming" })
    f.messages?.({ subChatId: "first-chat", chatId: "c", revision: 3 })
    expect(resume).not.toHaveBeenCalled()
    render({ status: "ready" })
    expect(resume).toHaveBeenCalledOnce()
    // Nothing is left over: a later idle render does not resume again.
    render({ messagesCount: 3 })
    expect(resume).toHaveBeenCalledOnce()
  })
  it("reattaches a first user turn started by the server without sending another prompt", () => {
    const { resume, render } = mount()
    expect(resume).toHaveBeenCalledOnce()
    render({ messagesCount: 2, lastMessageRole: "assistant" }); render({ status: "ready" })
    expect(resume).toHaveBeenCalledOnce()
  })
  it("waits for transcript hydration rather than permanently marking an empty mount checked", () => {
    const { resume, render } = mount({ messagesCount: 0, lastMessageRole: undefined })
    expect(resume).not.toHaveBeenCalled()
    render({ messagesCount: 1, lastMessageRole: "user" })
    expect(resume).toHaveBeenCalledOnce()
  })
  it("leaves SDK mount-time resume in charge when a stream id already exists", () => {
    const { resume } = mount({ streamId: "server-run" })
    expect(resume).not.toHaveBeenCalled()
  })
  it("does not compete with an active local send and checks after an uncertain send settles", () => {
    const { resume, render } = mount({ status: "submitted" })
    expect(resume).not.toHaveBeenCalled()
    render({ status: "error" })
    expect(resume).toHaveBeenCalledOnce()
  })
  it("does not resume an ordinary completed transcript", () => {
    const { resume } = mount({ messagesCount: 2, lastMessageRole: "assistant" })
    expect(resume).not.toHaveBeenCalled()
  })
  it("resumes an idle viewer on reconnect while leaving a streaming viewer alone", () => {
    f.target.status = "offline"
    const { resume, render } = mount({ messagesCount: 2, lastMessageRole: "assistant" })
    f.target.status = "connected"; render()
    expect(resume).toHaveBeenCalledOnce(); expect(f.reattach).toHaveBeenCalledOnce()
    render({ status: "streaming" }); f.resync?.()
    expect(resume).toHaveBeenCalledOnce(); expect(f.reattach).toHaveBeenCalledTimes(2)
  })
  it("refreshes a completed open chat when another client starts its next turn", () => {
    const { resume } = mount({ messagesCount: 2, lastMessageRole: "assistant" })
    f.changed?.({ runId: "external-run", subChatId: "first-chat", target: "workspace", status: "accepted" })
    expect(resume).toHaveBeenCalledOnce()
    f.changed?.({ runId: "external-run", subChatId: "first-chat", target: "workspace", status: "accepted" })
    expect(resume).toHaveBeenCalledOnce()
  })
  it("does not switch a parent viewer to its child or another chat", () => {
    const { resume } = mount({ messagesCount: 2, lastMessageRole: "assistant" })
    f.changed?.({ runId: "child", subChatId: "first-chat", target: "subagent", status: "accepted" })
    f.changed?.({ runId: "other", subChatId: "other-chat", target: "workspace", status: "accepted" })
    expect(resume).not.toHaveBeenCalled()
  })
  it("defers an external turn notification until the current viewer settles", () => {
    const { resume, render } = mount({ messagesCount: 2, lastMessageRole: "assistant", status: "streaming" })
    f.changed?.({ runId: "next-run", subChatId: "first-chat", target: "workspace", status: "accepted" })
    expect(resume).not.toHaveBeenCalled()
    render({ status: "ready" })
    expect(resume).toHaveBeenCalledOnce()
    render({ status: "ready" })
    expect(resume).toHaveBeenCalledOnce()
  })
  it("does not carry a deferred notification into a different chat", () => {
    const { resume, render } = mount({ messagesCount: 2, lastMessageRole: "assistant", status: "streaming" })
    f.changed?.({ runId: "next-run", subChatId: "first-chat", target: "workspace", status: "accepted" })
    render({ subChatId: "other-chat", status: "ready" })
    expect(resume).not.toHaveBeenCalled()
  })
})
