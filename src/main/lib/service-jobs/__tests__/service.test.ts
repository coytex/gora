import { describe, expect, it } from "vitest"
import { readServiceJobNote, serviceJobContext, serviceJobNoteText, type StartServiceJobInput } from "../../../../shared/service-jobs"
import { createServiceJobs, replaceNoteInMessages, type ServiceJobChat, type ServiceJobDeps, type ServiceJobRunState } from "../service"

const MESSAGES = {
  "chat-not-found": "no chat", "no-project": "no project", private: "private", "plan-mode": "plan", "no-folder": "no folder", "no-engine": "no engine", busy: "busy",
  noEngine: (detail: string) => `no engine: ${detail}`,
}

const CHAT: ServiceJobChat = { chatId: "c1", hasProject: true, visible: true, subChatId: "s1", planMode: false, folder: "/srv/p", engine: { provider: "claude-code", model: null } }
const INPUT: StartServiceJobInput = { chatId: "c1", kind: "structure.groups", title: "Group the actions", prompt: "Group them" }

function harness(overrides: Partial<ServiceJobDeps> = {}, chat: Partial<ServiceJobChat> | null = {}) {
  const store = new Map<string, unknown>()
  const runs = new Map<string, ServiceJobRunState>()
  const finish = new Map<string, (state: ServiceJobRunState) => void>()
  const transcript: any[] = []
  const started: string[] = []
  let ids = 0
  const deps: ServiceJobDeps = {
    chat: () => (chat === null ? null : { ...CHAT, ...chat }),
    chatOfProject: (projectId) => (projectId === "p1" ? "c1" : null),
    selection: async () => ({ provider: "kimi", model: "k3" }),
    startRun: async ({ runId }) => {
      started.push(runId)
      runs.set(runId, { status: "running", errorText: null })
      return { runId }
    },
    run: (runId) => runs.get(runId) ?? null,
    whenFinished: (runId) => new Promise((resolve) => finish.set(runId, (state) => { runs.set(runId, state); resolve(state) })),
    resultText: () => "Made 7 groups: Auth, Notes and five more.",
    appendNote: (_sub, message) => { transcript.push(message); return true },
    patchNote: (_sub, noteId, note, text) => {
      const at = transcript.findIndex((m) => m.id === noteId)
      if (at < 0) return false
      transcript[at] = { ...transcript[at], parts: [{ type: "text", text }], metadata: { ...transcript[at].metadata, serviceJob: note } }
      return true
    },
    store: { get: <T,>(key: string) => (store.get(key) as T) ?? null, set: (key, value) => { if (value === null) store.delete(key); else store.set(key, JSON.parse(JSON.stringify(value))) } },
    newId: () => `run-${++ids}`,
    ...overrides,
  }
  return { jobs: createServiceJobs(deps, () => MESSAGES), deps, store, runs, finish, transcript, started, restart: () => createServiceJobs(deps, () => MESSAGES) }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("service jobs: start and dedup", () => {
  it("starts a helper and writes one Gora note, never a user message", async () => {
    const h = harness()
    const result = await h.jobs.start(INPUT)
    expect(result).toEqual({ ok: true, runId: "run-1", chatId: "c1", kind: "structure.groups", already: false })
    expect(h.transcript).toHaveLength(1)
    const note = h.transcript[0]
    expect(note.role).not.toBe("user")
    expect(readServiceJobNote(note.metadata)).toMatchObject({ runId: "run-1", kind: "structure.groups", title: "Group the actions", status: "running" })
    expect(note.metadata.origin).toEqual({ kind: "agent", from: "Gora", status: "info" })
  })

  it("accepts a project id and uses its main chat", async () => {
    const h = harness()
    const result = await h.jobs.start({ projectId: "p1", kind: "k", title: "t", prompt: "p" })
    expect(result).toMatchObject({ ok: true, chatId: "c1" })
  })

  it("returns the running job of the same chat and kind instead of starting another", async () => {
    const h = harness()
    const first = await h.jobs.start(INPUT)
    const second = await h.jobs.start(INPUT)
    expect(second).toMatchObject({ ok: true, runId: "run-1", already: true })
    expect(h.started).toEqual(["run-1"])
    expect(h.transcript).toHaveLength(1)
    expect(first.ok && second.ok && first.runId === second.runId).toBe(true)
  })

  it("shares one start between overlapping calls", async () => {
    const h = harness()
    const [a, b] = await Promise.all([h.jobs.start(INPUT), h.jobs.start(INPUT)])
    expect(h.started).toHaveLength(1)
    expect(a).toEqual(b)
  })

  it("starts a different kind next to a running one, and the same kind again once it ended", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    const other = await h.jobs.start({ ...INPUT, kind: "structure.steps" })
    expect(other).toMatchObject({ ok: true, already: false, runId: "run-2" })
    h.finish.get("run-1")!({ status: "completed", errorText: null })
    await tick()
    const again = await h.jobs.start(INPUT)
    expect(again).toMatchObject({ ok: true, already: false, runId: "run-3" })
  })
})

describe("service jobs: gating returns a typed reason and starts nothing", () => {
  const cases: [string, Partial<ServiceJobChat> | null, string][] = [
    ["unknown chat", null, "chat-not-found"],
    ["a chat the caller cannot see", { visible: false }, "private"],
    ["a chat without a project", { hasProject: false }, "no-project"],
    ["a chat without a sub-chat", { subChatId: null }, "chat-not-found"],
    ["a chat in plan mode", { planMode: true }, "plan-mode"],
    ["a project without a folder", { folder: null }, "no-folder"],
  ]
  for (const [label, chat, reason] of cases) {
    it(label, async () => {
      const h = harness({}, chat)
      const result = await h.jobs.start(INPUT)
      expect(result).toMatchObject({ ok: false, reason })
      expect(h.started).toEqual([])
      expect(h.transcript).toEqual([])
    })
  }

  it("no available engine: the selection error is the reason, nothing is posted", async () => {
    const h = harness({ selection: async () => { throw new Error("claude-code is limited until 21:00") } })
    const result = await h.jobs.start(INPUT)
    expect(result).toEqual({ ok: false, reason: "no-engine", message: "no engine: claude-code is limited until 21:00" })
    expect(h.transcript).toEqual([])
  })

  it("no free helper place: busy, no note", async () => {
    const limit = Object.assign(new Error("Subagent limit"), { name: "SubagentLimitError" })
    const h = harness({ startRun: async () => { throw limit } })
    expect(await h.jobs.start(INPUT)).toMatchObject({ ok: false, reason: "busy" })
    expect(h.transcript).toEqual([])
    expect(h.store.size).toBe(0)
  })

  it("hands the main chat's engine to the selection as the default parent", async () => {
    let seen: unknown
    const h = harness({ selection: async (parent) => { seen = parent; return { provider: "kimi" } } })
    await h.jobs.start(INPUT)
    expect(seen).toEqual({ provider: "claude-code", model: null })
  })
})

describe("service jobs: the note's lifecycle", () => {
  it("running to done: the note carries the result, in place", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    h.finish.get("run-1")!({ status: "completed", errorText: null })
    await tick()
    expect(h.transcript).toHaveLength(1)
    expect(readServiceJobNote(h.transcript[0].metadata)).toMatchObject({ status: "done", summary: "Made 7 groups: Auth, Notes and five more." })
    expect(h.transcript[0].parts[0].text).toContain("finished")
  })

  it("failed: a one-line reason", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    h.finish.get("run-1")!({ status: "failed", errorText: "Kimi: rate limit\nretry later" })
    await tick()
    expect(readServiceJobNote(h.transcript[0].metadata)).toMatchObject({ status: "failed", reason: "Kimi: rate limit retry later" })
  })

  it("stopped by the owner", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    h.finish.get("run-1")!({ status: "cancelled", errorText: null })
    await tick()
    expect(readServiceJobNote(h.transcript[0].metadata)?.status).toBe("stopped")
  })

  it("survives a restart: the record is durable and the dead run is settled as failed", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    // the process restarted: the watcher is gone, the run row says interrupted
    h.runs.set("run-1", { status: "interrupted", errorText: null })
    const after = h.restart()
    after.reconcile("c1")
    expect(readServiceJobNote(h.transcript[0].metadata)).toMatchObject({ status: "failed" })
    // a new request of the kind starts a new job, not a ghost "already running"
    expect(await after.start(INPUT)).toMatchObject({ ok: true, already: false })
  })

  it("a run that vanished entirely counts as failed", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    h.runs.delete("run-1")
    h.restart().reconcile("c1")
    expect(readServiceJobNote(h.transcript[0].metadata)?.status).toBe("failed")
  })
})

describe("service jobs: what the main agent is told next", () => {
  it("nothing while the job runs; one line per ended job with its result; once", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    expect(h.jobs.pendingContext("c1")).toBeNull()
    h.finish.get("run-1")!({ status: "completed", errorText: null })
    await tick()
    const pending = h.jobs.pendingContext("c1")!
    expect(pending.text).toContain("structure.groups")
    expect(pending.text).toContain("Group the actions")
    expect(pending.text).toContain("finished")
    expect(pending.text).toContain("Made 7 groups")
    expect(pending.text).toContain("did not do this work")
    // claimed by a turn that is still running: a second turn does not carry the same lines
    expect(h.jobs.pendingContext("c1")).toBeNull()
    // that turn failed or was cancelled: the lines stay for the next one
    pending.release()
    const again = h.jobs.pendingContext("c1")!
    expect(again.text).toBe(pending.text)
    // that turn completed: told for good, never again
    again.commit()
    expect(h.jobs.pendingContext("c1")).toBeNull()
    expect(h.store.size).toBe(0)
  })

  it("a claim that was never settled lapses, so a lost turn cannot hide the lines for good", async () => {
    let clock = 1_000
    const h = harness({ now: () => clock })
    await h.jobs.start(INPUT)
    h.finish.get("run-1")!({ status: "completed", errorText: null })
    await tick()
    expect(h.jobs.pendingContext("c1")).not.toBeNull()
    expect(h.jobs.pendingContext("c1")).toBeNull()
    clock += 61 * 60_000
    expect(h.jobs.pendingContext("c1")).not.toBeNull()
  })

  it("a failed job is reported with its reason", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    h.finish.get("run-1")!({ status: "failed", errorText: "no tokens" })
    await tick()
    expect(h.jobs.pendingContext("c1")!.text).toMatch(/failed\. Result: no tokens/)
  })

  it("is read from durable data after a restart", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    h.runs.set("run-1", { status: "interrupted", errorText: "The server restarted" })
    const text = h.restart().pendingContext("c1")?.text
    expect(text).toContain("failed")
  })

  it("jobs of another chat are not mixed in", async () => {
    const h = harness()
    await h.jobs.start(INPUT)
    h.finish.get("run-1")!({ status: "completed", errorText: null })
    await tick()
    expect(h.jobs.pendingContext("c2")).toBeNull()
  })
})

describe("service jobs: clients of an open chat follow the note live", () => {
  it("the job's sub-chat is live from the start until its note is rewritten; clients are told at both ends, the end after the rewrite", async () => {
    const events: string[] = []
    const h = harness({
      changed: (chatId, subChatId, active) => events.push(`changed:${chatId}:${subChatId}:${active}`),
      appendNote: (_s, m) => { events.push("append"); h.transcript.push(m); return true },
      patchNote: (_s, id, note, text) => { events.push(`patch:${note.status}`); const at = h.transcript.findIndex((m: any) => m.id === id); h.transcript[at] = { ...h.transcript[at], parts: [{ type: "text", text }], metadata: { ...h.transcript[at].metadata, serviceJob: note } }; return true },
    } as Partial<ServiceJobDeps>)
    expect(h.jobs.activeSubChats()).toEqual([])
    await h.jobs.start(INPUT)
    expect(h.jobs.activeSubChats()).toEqual([{ chatId: "c1", subChatId: "s1" }])
    expect(events).toEqual(["append", "changed:c1:s1:true"])
    h.finish.get("run-1")!({ status: "completed", errorText: null })
    await tick()
    expect(events).toEqual(["append", "changed:c1:s1:true", "patch:done", "changed:c1:s1:false"])
    expect(h.jobs.activeSubChats()).toEqual([])
  })

  it("a start that is refused or cannot place its run never stays live", async () => {
    const limit = Object.assign(new Error("limit"), { name: "SubagentLimitError" })
    const h = harness({ startRun: async () => { throw limit } })
    await h.jobs.start(INPUT)
    expect(h.jobs.activeSubChats()).toEqual([])
  })

  it("a job that died with a restart is settled and notified when read", async () => {
    const changed: boolean[] = []
    const h = harness({ changed: (_c, _s, active) => { changed.push(active) } })
    await h.jobs.start(INPUT)
    h.runs.set("run-1", { status: "interrupted", errorText: null })
    h.restart().reconcile("c1")
    expect(changed).toEqual([true, false])
  })

  it("rewrites the note in place: same id and position, new data and text", () => {
    const messages = [{ id: "u1", role: "user" }, { id: "service-job:r", role: "assistant", parts: [{ type: "text", text: "old" }], metadata: { gora: "service-job", origin: { kind: "agent" } } }, { id: "a1", role: "assistant" }]
    const next = replaceNoteInMessages(messages, "service-job:r", { runId: "r", kind: "k", title: "t", status: "done" }, "new")!
    expect(next.map((m: any) => m.id)).toEqual(["u1", "service-job:r", "a1"])
    expect((next[1] as any).parts[0].text).toBe("new")
    expect((next[1] as any).metadata.serviceJob.status).toBe("done")
    expect((next[1] as any).metadata.origin).toEqual({ kind: "agent" })
    expect(replaceNoteInMessages(messages, "missing", { runId: "r", kind: "k", title: "t", status: "done" }, "x")).toBeNull()
  })
})

describe("service job text helpers", () => {
  it("the context is empty without ended jobs and the note text is one line", () => {
    expect(serviceJobContext([{ runId: "r", kind: "k", title: "t", status: "running" }])).toBeNull()
    expect(serviceJobNoteText({ runId: "r", kind: "k", title: "Group\nthe actions", status: "failed", reason: "boom" })).not.toContain("\n")
  })
})
