// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  runs: [] as any[],
  start: vi.fn(),
  refetch: vi.fn(),
  openPanel: vi.fn(),
  queryInputs: [] as any[],
  chatOf: { data: { chatId: "main" } as { chatId: string } | undefined },
}))
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    serviceJobs: {
      start: { useMutation: () => ({ mutateAsync: h.start }) },
      chatOf: { useQuery: (_input: unknown, opts: { enabled: boolean }) => ({ data: opts.enabled ? h.chatOf.data : undefined }) },
    },
    subagents: { backgroundRuns: { useQuery: (input: unknown) => { h.queryInputs.push(input); return { data: h.runs, refetch: h.refetch } } } },
  },
}))
vi.mock("../../dock/use-dock", () => ({ useDock: () => ({ openPanel: h.openPanel }) }))

import { useServiceJobs, type ServiceJobsApi } from "../use-service-jobs"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
let api: ServiceJobsApi
let onFinished: any
async function mount(target: { chatId?: string | null; projectId?: string | null }) {
  onFinished = vi.fn()
  function Probe() { api = useServiceJobs(target, { onFinished }); return null }
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<Probe />))
}
const run = (patch: Record<string, unknown>) => ({ runId: "r1", status: "running", statusReason: null, finishedAt: null, serviceJobKind: "structure.groups", ...patch })
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
  h.runs = []
  h.queryInputs = []
  for (const f of [h.start, h.refetch, h.openPanel]) f.mockReset()
})

describe("useServiceJobs", () => {
  it("reads the helper runs of the chat; a project resolves to its main chat", async () => {
    await mount({ projectId: "p1" })
    expect(h.queryInputs.at(-1)).toEqual({ chatIds: ["main"], limit: 40 })
    await act(async () => root!.unmount())
    h.queryInputs = []
    await mount({ chatId: "c7" })
    expect(h.queryInputs.at(-1)).toEqual({ chatIds: ["c7"], limit: 40 })
  })

  it("running: only runs that are service jobs and live; an exact kind or a test", async () => {
    h.runs = [run({}), run({ runId: "r2", serviceJobKind: null }), run({ runId: "r3", serviceJobKind: "structure.draft", status: "succeeded" })]
    await mount({ chatId: "c1" })
    expect(api.running("structure.groups")?.runId).toBe("r1")
    expect(api.running((kind) => kind.startsWith("structure."))?.runId).toBe("r1")
    expect(api.running("structure.draft")).toBeNull()
    expect(api.running("nothing")).toBeNull()
  })

  it("start sends the project's chat or the project, returns a refusal as a result and keeps its reason as the problem", async () => {
    await mount({ projectId: "p1" })
    h.start.mockResolvedValueOnce({ ok: false, reason: "busy", message: "Сейчас все места для помощников заняты." })
    let result: unknown
    await act(async () => { result = await api.start({ kind: "structure.groups", title: "t", prompt: "p" }) })
    expect(h.start).toHaveBeenCalledWith({ chatId: "main", kind: "structure.groups", title: "t", prompt: "p" })
    expect(result).toMatchObject({ ok: false, reason: "busy" })
    expect(api.problem("structure.groups")).toBe("Сейчас все места для помощников заняты.")
    expect(api.problem("structure.draft")).toBeNull()
    h.chatOf.data = undefined
    await act(async () => root!.unmount())
    await mount({ projectId: "p1" })
    h.start.mockResolvedValueOnce({ ok: true, runId: "r1", chatId: "main", kind: "k", already: false })
    await act(async () => { await api.start({ kind: "k", title: "t", prompt: "p" }) })
    expect(h.start).toHaveBeenLastCalledWith({ projectId: "p1", kind: "k", title: "t", prompt: "p" })
    h.chatOf.data = { chatId: "main" }
  })

  it("a failure is a problem only when it ended while this view was open, in one line", async () => {
    h.runs = [run({ status: "failed", statusReason: "Kimi: лимит\nпопробуйте позже", finishedAt: 1 })]
    await mount({ chatId: "c1" })
    expect(api.problem("structure.groups")).toBeNull()
    await act(async () => root!.unmount())
    h.runs = [run({ status: "failed", statusReason: "Kimi: лимит\nпопробуйте позже", finishedAt: Date.now() + 1000 })]
    await mount({ chatId: "c1" })
    expect(api.problem("structure.groups")).toBe("Kimi: лимит")
  })

  it("tells the feature when a job that was running has ended, once", async () => {
    h.runs = [run({})]
    const onDone = vi.fn()
    function Probe({ tick }: { tick: number }) { api = useServiceJobs({ chatId: "c1" }, { onFinished: onDone }); void tick; return null }
    root = createRoot(document.body.appendChild(document.createElement("div")))
    await act(async () => root!.render(<Probe tick={0} />))
    expect(onDone).not.toHaveBeenCalled()
    h.runs = [run({ status: "succeeded", finishedAt: 5 })]
    await act(async () => root!.render(<Probe tick={1} />))
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onDone.mock.calls[0]![0]).toMatchObject({ runId: "r1", serviceJobKind: "structure.groups" })
    await act(async () => root!.render(<Probe tick={2} />))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it("open shows the helper in «Фоновые задачи»", async () => {
    await mount({ chatId: "c1" })
    api.open("r1")
    expect(h.openPanel).toHaveBeenCalledWith("tasks", { reveal: { kind: "task", taskId: "run:r1" } })
  })
})
