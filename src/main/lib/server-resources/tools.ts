/**
 * `server_status` and `heavy_slot`: the agent-facing side of server resources. Defined once (zod) and wrapped by the engine
 * paths in subagents/managed-tools.ts. Model-facing text, English.
 */
import { z } from "zod"
import { getSqlite } from "../db"
import { projectIdForChat } from "../servers/scope"
import { createSlotDeps, enqueue, poll, release, renewLease, snapshot, DEFAULT_MEM_MB, type SlotView } from "./slots"
import { buildServerStatus, realStatusDeps, type TaskRef } from "./status"

export const SERVER_STATUS_TOOL_NAME = "server_status"
export const HEAVY_SLOT_TOOL_NAME = "heavy_slot"

export const serverStatusToolDefinition = {
  description:
    "The server's free memory, CPU load, process budget, Docker containers per task and the heavy-job queue, in one call. When a task ends, its processes go and (if it failed or was cancelled) containers whose mounts lie in its worktree are removed; label a container `gora.keep=true` to keep it, or `gora.task=<task id>` to tie it to the task. Use it instead of running free, nproc or docker ps by hand, and when a run died without an obvious reason (OOM kills are counted).",
  schema: z.object({}).strict(),
}

export const heavySlotToolDefinition = {
  description:
    "Heavy-job slots shared by all tasks on this server (a FIFO queue sized by free memory and CPU). Take one BEFORE starting a Docker stack, an e2e run or a big build, and release it when done. action acquire: joins the queue (memoryMb = what the job needs, default 4096; label = what it is); returns granted:true, or granted:false with your position: call acquire again (same label) to keep your place and check (a waiting place lasts 15 minutes); waitSeconds (max 60) waits inside the call. action release: gives the slot back (id from acquire); a task that ends releases its slots by itself and a slot expires after 45 minutes unless renewed (action renew). action status: the queue. In a shell the same is `gora-slot run --mem 6g -- <command>`.",
  schema: z.object({
    action: z.enum(["acquire", "release", "renew", "status"]),
    memoryMb: z.number().int().min(256).max(131072).optional(),
    label: z.string().max(80).optional(),
    waitSeconds: z.number().int().min(0).max(60).optional(),
    id: z.string().optional().describe("release / renew: the id from acquire."),
  }).strict(),
}

function taskRefs(projectId: string | null): TaskRef[] {
  // Only the caller's own project: other projects' task titles, ids and containers are not shown (private projects).
  if (!projectId) return []
  try {
    const rows = getSqlite()
      .prepare("SELECT t.id AS id, t.title AS title, t.status AS status, c.worktree_path AS worktreePath FROM project_tasks t LEFT JOIN chats c ON c.id = t.task_chat_id WHERE t.status NOT IN ('done','failed','cancelled') AND t.project_id = ?")
      .all(projectId) as TaskRef[]
    return rows
  } catch {
    return []
  }
}

export async function executeServerStatusTool(context?: { parent: { chatId: string } }): Promise<Record<string, unknown>> {
  const chatId = context?.parent.chatId ?? null
  const projectId = chatId ? projectIdForChat(chatId) : null
  return { ok: true, ...(await buildServerStatus(realStatusDeps(() => taskRefs(projectId)), { chatId })) }
}

const grantView = (view: SlotView) =>
  view.state === "held"
    ? { ok: true, granted: true, id: view.id, leaseMinutes: view.leaseSeconds === null ? null : Math.round(view.leaseSeconds / 60), note: "Release it when the run is over (action release)." }
    : { ok: true, granted: false, id: view.id, position: view.position, note: "Not yet: memory or CPU is busy, or others are ahead. Call acquire again with the same label to keep your place." }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function executeHeavySlotTool(raw: unknown, context: { parent: { chatId: string }; signal?: AbortSignal }): Promise<Record<string, unknown>> {
  const input = heavySlotToolDefinition.schema.parse(raw)
  const deps = createSlotDeps()
  if (input.action === "status") {
    const queue = snapshot(deps)
    const redact = (slot: SlotView) => (slot.owner === context.parent.chatId ? slot : { ...slot, label: "", owner: "" })
    return { ok: true, ...queue, held: queue.held.map(redact), waiting: queue.waiting.map(redact) }
  }
  if (input.action === "release") {
    if (!input.id) return { ok: false, error: "release needs the id from acquire." }
    return { ok: true, released: release(deps, input.id, context.parent.chatId) }
  }
  if (input.action === "renew") {
    if (!input.id) return { ok: false, error: "renew needs the id from acquire." }
    return renewLease(deps, input.id, undefined, context.parent.chatId) ? { ok: true, renewed: true } : { ok: false, error: "No held slot with that id (it may have expired)." }
  }
  let view = enqueue(deps, { label: input.label ?? "", owner: context.parent.chatId, memMb: input.memoryMb ?? DEFAULT_MEM_MB })
  const until = Date.now() + (input.waitSeconds ?? 0) * 1000
  while (view.state === "waiting" && Date.now() < until && !context.signal?.aborted) {
    await sleep(2_000)
    const next = poll(deps, view.id)
    if (!next) break
    view = next
  }
  return grantView(view)
}
