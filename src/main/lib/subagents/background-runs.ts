/**
 * Subagent runs as the «Фоновые задачи» panel shows them
 * (`subagents.backgroundRuns`): the durable `runs` row, so runs that finished
 * before a restart are still listed, overlaid with the in-memory activity
 * snapshot while it exists (live status, current tool, latest text). Pure:
 * the router reads the rows, the input and the snapshot.
 */
import type { SubagentRunSnapshot } from "../../../shared/subagent-activity"
import type { RunRecord, RunStatus } from "../runs/registry"
import { tm } from "../i18n"

/** One status for durable rows and live snapshots; `stopped` = cancelled (owner, parent or stall watchdog). */
export type BackgroundRunStatus =
  | "running"
  | "stalled"
  | "succeeded"
  | "stopped"
  | "failed"
  | "interrupted"
  | "uncertain"

export interface BackgroundRun {
  runId: string
  /** The run whose Task tool spawned this one (another subagent when nested). */
  parentRunId: string | null
  chatId: string
  provider: string
  /** The model the run uses (requested, else the engine's default for it); null when unknown. */
  model: string | null
  /** The reasoning level the run was started with, when it has one. */
  effort: string | null
  /** Routing moved this run off the engine that was asked for or defaulted (the note says why); null when it ran where it was sent. */
  moved?: string | null
  /** The engine reported another model than the one asked for (`model` is the reported one): what was asked. */
  askedModel?: string
  agentName: string | null
  /** The Task description, else the agent name. */
  title: string
  status: BackgroundRunStatus
  /** Why it stopped, failed or was interrupted: the snapshot's reason, else the row's error. */
  statusReason: string | null
  startedAt: number
  /** Set on terminal rows only. */
  finishedAt: number | null
  /** The tool in flight (live snapshot only). */
  currentTool: string | null
  /** The last ~300 characters of text output (live snapshot only). */
  outputTail: string | null
  /** The `kind` of a service job (machine-written work started by a feature), else null. */
  serviceJobKind?: string | null
}

const OUTPUT_TAIL_CHARS = 300

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function backgroundStatus(status: RunStatus, snapshot: SubagentRunSnapshot | undefined): BackgroundRunStatus {
  switch (status) {
    case "accepted":
    case "running": {
      // The activity registry settles first (owner stop, stall timeout) while the durable row is still finishing.
      const live = snapshot?.status
      return live === "stalled" || live === "stopped" || live === "failed" || live === "succeeded" ? live : "running"
    }
    case "completed":
      return "succeeded"
    case "cancelled":
      return "stopped"
    default:
      return status
  }
}

/** The text output (adjacent deltas are already merged; tool calls separate the pieces), cut to its tail. */
function textTail(snapshot: SubagentRunSnapshot): string | null {
  const text = snapshot.events
    .flatMap((event) => (event.type === "text-delta" ? [event.text] : []))
    .join("\n")
    .trim()
  if (!text) return null
  return text.length > OUTPUT_TAIL_CHARS ? `…${text.slice(-OUTPUT_TAIL_CHARS).trimStart()}` : text
}

/** The note of a run that routing moved to another engine (a limit, the owner's rules), stored with its selection at admission. */
export function runMovedOf(input: Record<string, unknown> | null): string | null {
  const selection = input?.selection
  return selection && typeof selection === "object" ? nonEmpty((selection as { fallbackNote?: unknown }).fallbackNote) : null
}

const modelBase = (id: string): string => id.replace(/\[[^\]]*\]$/, "").trim().toLowerCase()

/**
 * Whether what the engine reported is the model that was asked for: the same id (a `[level]` tag aside), or the asked name is an
 * alias without a version (`opus`) that the reported id carries (`claude-opus-5-5`). A different version is a different model.
 */
export function sameReportedModel(asked: string, reported: string): boolean {
  const a = modelBase(asked)
  const b = modelBase(reported)
  if (a === b) return true
  return !/\d/.test(a) && b.includes(a)
}

/**
 * The model and level of a run. The label shows the model the engine itself reported at run time (`record.resolvedModel`, or
 * the live snapshot) whenever there is one that is not the asked model: the engine may have run something else than what
 * was requested (a dead model it replaced, its own default), and `askedModel` then says what was asked. Without a report: what the durable
 * input names (the requested model, else the default the catalog resolved), then the engine's own default Gora read before
 * the run (`selection.reportedModel`, only a guess). Null model: the engine's choice is unknown, the label shows the provider alone.
 */
export function runEngineOf(
  record: Pick<RunRecord, "resolvedModel">,
  input: Record<string, unknown> | null,
  snapshot?: Pick<SubagentRunSnapshot, "model">,
): { model: string | null; effort: string | null; askedModel?: string } {
  const selection = input?.selection
  const guess = selection && typeof selection === "object" ? nonEmpty((selection as { reportedModel?: unknown }).reportedModel) : null
  const asked = nonEmpty(input?.model)
  const reported = nonEmpty(record.resolvedModel) ?? nonEmpty(snapshot?.model)
  const effort = nonEmpty(input?.effort)
  if (asked && reported && !sameReportedModel(asked, reported)) return { model: reported, effort, askedModel: asked }
  return { model: asked ?? reported ?? guess, effort }
}

export function toBackgroundRun(
  record: RunRecord,
  input: Record<string, unknown> | null,
  snapshot?: SubagentRunSnapshot,
): BackgroundRun {
  const requested = input?.requestedSelection
  const description = requested && typeof requested === "object"
    ? nonEmpty((requested as { description?: unknown }).description)
    : null
  const agentName = nonEmpty(input?.agentName) ?? nonEmpty(snapshot?.agentName)
  const status = backgroundStatus(record.status, snapshot)
  const live = status === "running" || status === "stalled"
  let statusReason: string | null = null
  if (status === "stopped") statusReason = nonEmpty(snapshot?.statusReason) ?? nonEmpty(record.errorText)
  else if (!live && status !== "succeeded") statusReason = nonEmpty(record.errorText) ?? nonEmpty(snapshot?.statusReason)
  return {
    runId: record.id,
    parentRunId: record.parentRunId,
    chatId: record.chatId,
    provider: record.provider,
    ...runEngineOf(record, input, snapshot),
    moved: runMovedOf(input),
    agentName,
    title: description ?? nonEmpty(snapshot?.taskTitle) ?? agentName ?? tm("srvMisc.subagents.defaultTitle"),
    status,
    statusReason,
    startedAt: record.startedAt ?? record.acceptedAt,
    finishedAt: live ? null : record.finishedAt ?? snapshot?.finishedAt ?? record.updatedAt,
    currentTool: live ? snapshot?.currentTool ?? null : null,
    outputTail: snapshot ? textTail(snapshot) : null,
    serviceJobKind: nonEmpty((input?.serviceJob as { kind?: unknown } | undefined)?.kind),
  }
}
