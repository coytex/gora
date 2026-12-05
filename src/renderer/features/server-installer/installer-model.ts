/** Pure view logic of the server installer screens: error wording, check lines, step display, option defaults. */
import type { Translate } from "../../../shared/i18n"
import type { HostCheck, HostEvaluation, ImageChoice, InstallFailureCode, InstallOptions, InstallStepId, InstallStepState, InstallerMode, ReachState } from "../../../shared/server-installer"
import { DEFAULT_INSTALL_OPTIONS } from "../../../shared/server-installer"
import { formatGb, formatGbDecimal } from "../../lib/format-gb"

export interface ErrorContext {
  host: string
  port: number
  user: string
}

/** `data.cause` and message of a tRPC client error (or anything thrown). */
export function errorParts(error: unknown): { cause: string | null; message: string } {
  const record = error as { data?: { cause?: unknown }; message?: unknown } | null
  return {
    cause: typeof record?.data?.cause === "string" ? record.data.cause : null,
    message: typeof record?.message === "string" ? record.message : "",
  }
}

const KNOWN_ERRORS = new Set([
  "timeout", "refused", "dns", "auth", "passphrase", "password-disabled", "no-admin", "throttled", "no-key-file", "key-not-accepted",
  "hostkey-changed", "hostkey-unknown", "closed", "invalid-input", "image-unset", "already-installed", "unsupported-host",
])

/** The text under the form for a failed connect, in the design's wording (screen 4b table). */
export function describeInstallerError(t: Translate, error: unknown, ctx: ErrorContext): string {
  const { cause } = errorParts(error)
  const key = cause && KNOWN_ERRORS.has(cause) ? cause : "generic"
  return t(`serverInstaller.errors.${key}`, { host: ctx.host, port: ctx.port, user: ctx.user })
}

export function describeReach(t: Translate, state: ReachState, port: number): string {
  return t(`serverInstaller.reach.${state}`, { port })
}

/** What happened, what it means and the one thing to do, in the words of the mockup (error states). */
export function describeFailure(t: Translate, code: InstallFailureCode): { title: string; what: string; todo: string } {
  return {
    title: t(`serverInstaller.install.fail.${code}.title`),
    what: t(`serverInstaller.install.fail.${code}.what`),
    todo: t(`serverInstaller.install.fail.${code}.todo`),
  }
}

/** Failures that clear up by themselves (the network came back): Gora tries again on its own, a few times. */
export const AUTO_RETRY_CODES: readonly InstallFailureCode[] = ["connection-lost", "image-download"]
export const AUTO_RETRY_SECONDS = 30
export const AUTO_RETRY_MAX = 3

/** Which buttons the failure panel offers (screen 4e failure table). */
export interface FailureActions {
  retry: boolean
  skip: InstallStepId | null
  rollback: boolean
  log: boolean
}

const SKIPPABLE: readonly InstallStepId[] = ["apt", "tailscale", "keepawake", "firewall", "harden"]

export function failureActions(step: InstallStepState | undefined, code: InstallFailureCode | undefined, existing = false): FailureActions {
  const paused = code === "connection-lost" || code === "cancelled"
  return {
    retry: true,
    skip: step && SKIPPABLE.includes(step.id) && !paused ? step.id : null,
    rollback: !existing && !paused && code !== "busy-updates",
    log: true,
  }
}

export function progressOf(steps: readonly InstallStepState[]): { done: number; total: number } {
  return { total: steps.length, done: steps.filter((s) => s.status === "done" || s.status === "skipped").length }
}

/** Defaults of the "Дополнительно" block. An own machine usually must not sleep; the firewall stays off for it (it is behind a router). */
export function defaultOptions(mode: InstallerMode, facts: { sleepPossible?: boolean } | null): InstallOptions {
  return { ...DEFAULT_INSTALL_OPTIONS, keepAwake: mode === "own" && Boolean(facts?.sleepPossible), firewall: mode === "rent" }
}

/** The address the desktop will use: tailscale only when this computer is on a tailnet too, otherwise the address typed. */
export function pickConnectHost(
  hosts: ReadonlyArray<{ kind: "ssh" | "lan" | "tailscale"; host: string }>,
  localTailscale: "absent" | "installed" | "running",
): string | undefined {
  if (localTailscale === "running") return hosts.find((h) => h.kind === "tailscale")?.host ?? hosts[0]?.host
  return hosts.find((h) => h.kind !== "tailscale")?.host ?? hosts[0]?.host
}

export function validPort(value: string): number | null {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null
}

export function validAccess(form: { host: string; port: string; user: string; mode: "password" | "key"; password: string; keyFile: string }): boolean {
  if (!form.host.trim() || validPort(form.port) === null || !form.user.trim()) return false
  return form.mode === "password" ? form.password.length > 0 : form.keyFile.trim().length > 0
}

/** The «Образ сервера» row of the check list: where the image comes from, or plainly what to do when there is none. */
export function describeImageSource(t: Translate, choice: ImageChoice | null): { level: "ok" | "warn" | "fail"; text: string } | null {
  if (!choice) return null
  switch (choice.origin) {
    case "env": return { level: "ok", text: t("serverInstaller.image.env", { ref: choice.ref ?? "" }) }
    case "connected": return { level: "ok", text: t("serverInstaller.image.connected", { ref: choice.ref ?? "" }) }
    case "registry": return { level: "ok", text: t("serverInstaller.image.registry", { ref: choice.ref ?? "" }) }
    case "custom-registry": return { level: "ok", text: t("serverInstaller.image.customRegistry", { ref: choice.ref ?? "" }) }
    case "file": return { level: "ok", text: t("serverInstaller.image.file", { name: choice.fileName ?? "" }) }
    case "none": return { level: "fail", text: t("serverInstaller.image.none") }
  }
}

/** A registry reference the owner may type: no spaces, a name with optional :tag or @sha256 digest. */
export function validRegistryRef(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,511}$/.test(value.trim())
}

// ── the check, in plain rows ───────────────────────────────────────────────────

export type RowLevel = "ok" | "warn" | "bad"
export interface CheckRowModel { id: string; label: string; verdict: string; fact?: string; level: RowLevel }

const GROUPS: Array<{ id: "os" | "memory" | "disk" | "internet"; label: string; ids: ReadonlyArray<HostCheck["id"]> }> = [
  { id: "os", label: "serverInstaller.check.rowOs", ids: ["os", "osUntested", "osUnsupported", "hostMac", "hostWindows", "arch", "virt", "cgroup", "systemd"] },
  { id: "memory", label: "serverInstaller.check.rowMemory", ids: ["memory", "memoryLow"] },
  { id: "disk", label: "serverInstaller.check.rowDisk", ids: ["disk", "diskLow"] },
  { id: "internet", label: "serverInstaller.check.rowInternet", ids: ["internet"] },
]
const OTHER_WARN: Partial<Record<HostCheck["id"], string>> = { otherServices: "serverInstaller.check.vOthers", reboot: "serverInstaller.check.vReboot", sleep: "serverInstaller.check.vSleep" }
const OTHER_STOP: ReadonlyArray<HostCheck["id"]> = ["port4820", "admin"]

/** «8 ГБ» for a measured value: whole gigabytes, the locale's separators (see `formatGb`). */
export const gb = (t: Translate, value: unknown, needed?: number) => t("serverInstaller.common.gb", { n: formatGb(t, value, { needed }) })

/**
 * The four things a person understands (system, memory, disk, internet) plus whatever else the host check found, each as
 * «verdict first, fact after». A stop shows the full sentence of why; the engine's levels (ok / warn / stop) decide the colour.
 */
export function checkRows(t: Translate, evaluation: HostEvaluation): CheckRowModel[] {
  const rows: CheckRowModel[] = []
  for (const group of GROUPS) {
    const found = evaluation.checks.filter((check) => group.ids.includes(check.id))
    const stop = found.find((check) => check.level === "stop")
    const warn = found.find((check) => check.level === "warn")
    const label = t(group.label)
    if (stop) { rows.push({ id: group.id, label, verdict: t(`serverInstaller.check.stop.${stop.id}`, stop.params), level: "bad" }); continue }
    const main = warn ?? found[0]
    if (group.id === "os") rows.push({ id: "os", label, verdict: warn ? t("serverInstaller.check.vUntested") : t("serverInstaller.check.vOk"), fact: main ? String(main.params?.name ?? "") || undefined : undefined, level: warn ? "warn" : "ok" })
    else if (group.id === "memory") rows.push({ id: "memory", label, verdict: warn ? t("serverInstaller.check.vLittle") : t("serverInstaller.check.vEnough"), fact: main?.params?.gb !== undefined ? gb(t, main.params.gb) : undefined, level: warn ? "warn" : "ok" })
    else if (group.id === "disk") rows.push({ id: "disk", label, verdict: warn ? t("serverInstaller.check.vLittle") : t("serverInstaller.check.vEnough"), fact: main?.params?.gb !== undefined ? gb(t, main.params.gb) : undefined, level: warn ? "warn" : "ok" })
    else rows.push({ id: "internet", label, verdict: t("serverInstaller.check.vHas"), level: "ok" })
  }
  for (const check of evaluation.checks) {
    if (check.level === "stop" && OTHER_STOP.includes(check.id)) rows.push({ id: check.id, label: t("serverInstaller.check.rowOther"), verdict: t(`serverInstaller.check.stop.${check.id}`, check.params), level: "bad" })
    else if (check.level === "warn" && OTHER_WARN[check.id]) rows.push({ id: check.id, label: t("serverInstaller.check.rowOther"), verdict: t(OTHER_WARN[check.id]!, check.params), level: "warn" })
  }
  return rows
}

/** The first thing that stops an installation, as a sentence (null when nothing does). */
export function firstStop(t: Translate, evaluation: HostEvaluation): { id: HostCheck["id"]; text: string; params?: Record<string, string | number> } | null {
  const stop = evaluation.checks.find((check) => check.level === "stop" && check.id !== "installed")
  return stop ? { id: stop.id, text: t(`serverInstaller.check.stop.${stop.id}`, stop.params), params: stop.params } : null
}

// ── the live log: five stages of plain sentences ───────────────────────────────

export type StageId = "prepare" | "download" | "start" | "protect" | "connect"
export const STAGE_IDS: readonly StageId[] = ["prepare", "download", "start", "protect", "connect"]

const STAGE_OF: Record<InstallStepId, StageId> = {
  apt: "prepare", base: "prepare", docker: "prepare", user: "prepare",
  image: "download",
  compose: "start", pair: "start",
  tunnel: "protect", firewall: "protect", keepawake: "protect", tailscale: "protect", harden: "protect",
  finish: "connect",
}

export function stageOf(id: InstallStepId): StageId { return STAGE_OF[id] }

/** A raw line of the host log, with the time it arrived, shown muted under the sentence of the step it belongs to. */
export interface TechLine { time: string; text: string }
export type TechByStep = Readonly<Record<string, readonly TechLine[]>>
export interface LogLine { id: string; status: "run" | "done" | "fail" | "skipped"; text: string; tech?: readonly TechLine[] }
export interface LogStage { id: StageId; title: string; state: "pending" | "run" | "done" | "fail"; lines: LogLine[] }
export interface LogModel {
  title: string
  live: "run" | "fin" | "stop"
  stages: LogStage[]
  /** Index of the stage that is going on (0 to 4); 5 when finished. */
  stage: number
}

/** The server image is about this big; the engine reports megabytes only, so the percentage is an estimate against it. */
export const IMAGE_APPROX_GB = 1.4

export const imageSize = (t: Translate) => t("serverInstaller.common.gb", { n: formatGbDecimal(t, IMAGE_APPROX_GB) })

/** An estimate, never 100 until the step really finishes. */
export function downloadPercent(mb: number): number {
  return Math.max(1, Math.min(99, Math.round((mb / (IMAGE_APPROX_GB * 1024)) * 100)))
}

/** Lines the engine writes for itself («[user] running»): not something a person (or the details view) should read. */
const INTERNAL_LINE = /^\[[\w-]+\]\s*(running|ok|done|start(ed)?|finish(ed)?)?\s*$/i

/** Adds the new raw lines of the host log to the step that is going on; the byte counter of a download replaces itself. */
export function appendTech(prev: TechByStep, steps: readonly InstallStepState[], logTail: readonly string[], time: string): TechByStep {
  const active = steps.find((step) => step.status === "failed") ?? steps.find((step) => step.status === "running")
  if (!active) return prev
  const mine = prev[active.id] ?? []
  let next = [...mine]
  for (const raw of logTail) {
    const text = raw.trim()
    if (!text || INTERNAL_LINE.test(text)) continue
    const counter = /^Downloading the image .*: \d+\s*MB$/.test(text)
    const last = next[next.length - 1]
    if (last && last.text === text) continue
    if (counter && last && /^Downloading the image .*: \d+\s*MB$/.test(last.text)) next[next.length - 1] = { time: last.time, text }
    else next.push({ time, text })
  }
  if (active.status === "failed" && active.detail && !next.some((line) => line.text === active.detail)) next.push({ time, text: active.detail })
  next = next.slice(-8)
  if (next.length === mine.length && next.every((line, index) => line === mine[index])) return prev
  return { ...prev, [active.id]: next }
}

/** «412 MB» of the engine's «Downloading the image …: 412 MB», when the download is the thing going on. */
export function downloadedMb(logTail: readonly string[]): number | null {
  for (let i = logTail.length - 1; i >= 0; i--) {
    const match = /(\d+)\s*MB/.exec(logTail[i]!)
    if (match) return Number(match[1])
  }
  return null
}

/** The engine's steps and log, as the five stages of the mockup with one plain sentence per step. */
export function buildLogModel(t: Translate, input: { steps: readonly InstallStepState[]; logTail: readonly string[]; phase: string | undefined; failure?: InstallFailureCode; tech?: TechByStep }): LogModel {
  const { steps, logTail, phase, failure, tech } = input
  const size = imageSize(t)
  const stuck = phase === "failed" || phase === "paused"
  const finished = phase === "done"
  const mb = downloadedMb(logTail)
  const stages: LogStage[] = STAGE_IDS.map((id) => ({ id, title: t(`serverInstaller.log.stages.${id}`), state: "pending", lines: [] }))
  const started = steps.some((step) => step.status !== "pending")
  if (started) stages[0]!.lines.push({ id: "connect", status: "done", text: t("serverInstaller.log.ok.connect") })
  for (const step of steps) {
    if (step.status === "pending") continue
    const stage = stages.find((s) => s.id === STAGE_OF[step.id])!
    const bad = step.status === "failed" || (step.status === "running" && stuck)
    const downloading = step.id === "image" && mb !== null
    const text = bad && failure ? (downloading && failure === "image-download" ? t("serverInstaller.log.dlFail", { pct: downloadPercent(mb), mb: t("serverInstaller.log.mb", { n: mb }), size }) : t(`serverInstaller.install.fail.${failure}.title`))
      : step.status === "done" ? t(`serverInstaller.log.ok.${step.id}`, { size })
      : step.status === "skipped" ? `${t(`serverInstaller.log.run.${step.id}`, { size })} · ${t("serverInstaller.log.skipped")}`
      : t(`serverInstaller.log.run.${step.id}`, { size })
    const withPct = downloading && step.status === "running" && !bad ? `${text} · ${downloadPercent(mb)}%` : text
    const own = tech?.[step.id]
    stage.lines.push({ id: step.id, status: bad ? "fail" : step.status === "running" ? "run" : step.status === "skipped" ? "skipped" : "done", text: withPct, tech: own && own.length > 0 ? own : undefined })
  }
  for (const stage of stages) {
    const ids = steps.filter((step) => STAGE_OF[step.id] === stage.id)
    const failed = stage.lines.some((line) => line.status === "fail")
    const running = stage.lines.some((line) => line.status === "run")
    const allDone = ids.length > 0 && ids.every((step) => step.status === "done" || step.status === "skipped")
    stage.state = failed ? "fail" : allDone ? "done" : running || stage.lines.length > 0 ? "run" : "pending"
  }
  const stage = finished ? STAGE_IDS.length : Math.max(0, stages.findIndex((s) => s.state === "run" || s.state === "fail"))
  return {
    title: finished ? t("serverInstaller.log.titleDone") : stuck ? t("serverInstaller.log.titlePaused") : t("serverInstaller.log.title"),
    live: finished ? "fin" : stuck ? "stop" : "run",
    stages,
    stage,
  }
}

/** The line of the left column while installing: what Gora is doing right now, with the stage under it. */
export function currentAction(t: Translate, steps: readonly InstallStepState[], logTail: readonly string[]): { text: string; stage: StageId } | null {
  const running = steps.find((step) => step.status === "running") ?? steps.find((step) => step.status === "pending")
  if (!running) return null
  const mb = running.id === "image" ? downloadedMb(logTail) : null
  const text = t(`serverInstaller.log.run.${running.id}`, { size: imageSize(t) })
  return { text: mb !== null ? `${text} · ${downloadPercent(mb)}%` : text, stage: STAGE_OF[running.id] }
}
