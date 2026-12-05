/**
 * The Mac-access tools (mac_status, mac_request_access, mac_command, mac_result, mac_delegate) in the owner's
 * words: «Запросил доступ к Mac: Терминал на 1 ч — выдан», «Mac · Терминал: npm test», «Доступ остановлен
 * владельцем». Pure: the row and the details read it; the raw call stays behind «Подробнее».
 */
import { currentIntlLocale, translate } from "../../../lib/i18n"
import { extractGoraMcpMeta, stripGoraMcpMeta } from "../../../../shared/acp-mcp-tool-normalizer"
import { executorScopeShort, executorStandingScopeShort } from "../../../../shared/executor-protocol/local-api"
import { SCOPES, type Scope } from "../../../../shared/executor-protocol/schemas"
import { formatLeft } from "../../mac-executor/executor-state"
import { unwrapMcpOutput } from "./agent-mcp-labels"
import { oneLine } from "./agent-tool-utils"

export type MacToolKind = "status" | "request" | "command" | "result" | "delegate"

const NAME = /(?:^|[^a-z0-9])mac_(status|request_access|command|result|delegate)$/i
const KIND: Record<string, MacToolKind> = { status: "status", request_access: "request", command: "command", result: "result", delegate: "delegate" }

/** Which Mac tool a part is, from its name; for an MCP call whose name is opaque, from the shape of its arguments. */
export function macToolKind(part: any, mcp?: { toolName: string } | boolean): MacToolKind | null {
  const input = part?.input && typeof part.input === "object" ? part.input : {}
  const names = [typeof mcp === "object" ? mcp.toolName : "", extractGoraMcpMeta(part)?.tool, part?.type, input.toolName, input._acpTitle]
  for (const name of names) {
    const match = typeof name === "string" ? NAME.exec(name.trim()) : null
    if (match) return KIND[match[1]!.toLowerCase()] ?? null
  }
  if (!mcp) return null
  if (typeof input.grantId === "string" && input.command && typeof input.command === "object" && typeof input.command.op === "string") return "command"
  if (Array.isArray(input.scopes) && typeof input.intent === "string" && typeof input.childRunId !== "string") return "request"
  return null
}

export interface MacToolError {
  code: string
  reason: string
  /** The sentence written for the agent (after the code). */
  message: string
}

/** Codes the Mac tools themselves throw or answer with; found anywhere in an error text. */
const EXTRA_KNOWN_CODES = ["NO_ACTIVE_GRANT", "UNKNOWN_RESULT_ID", "TASK_ENDED", "TASK_CONTEXT_MISMATCH", "SERVER_MAC_EXECUTOR_DISABLED", "PREVIEW_FAILED", "PREVIEW_UNSUPPORTED", "NOT_DIRECT_TASK_CHILD", "CHILD_CONTEXT_CHANGED"]
/**
 * `CODE`, `CODE/REASON` or `CODE: sentence` in an error text. A code the tools know is found anywhere; any other
 * UPPER_SNAKE word counts only at the very start (the tools write the code first). Before this, any such word anywhere in
 * a text (an environment variable like PIP_INDEX_URL in a command's output) was taken for the error code, and the card
 * said «Действие на Mac не выполнено (PIP_INDEX_URL)».
 */
export function parseMacToolError(text: unknown): MacToolError | null {
  if (typeof text !== "string") return null
  const pattern = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?:\/([A-Z_]+))?(?::\s*([\s\S]*))?/g
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const code = match[1]!, atStart = /^\s*(?:(?:Error|MCP error[^:\n]{0,12}|Tool[^:\n]{0,20}):\s*)?$/i.test(text.slice(0, match.index))
    if (!atStart && !ERROR_KEYS[code] && !EXTRA_KNOWN_CODES.includes(code)) continue
    return { code, reason: match[2] ?? "", message: (match[3] ?? "").trim() }
  }
  return null
}

const ERROR_KEYS: Record<string, string> = {
  REVOKED: "revoked", GRANT_REVOKED: "revoked",
  EXPIRED: "expired", GRANT_EXPIRED: "expired",
  COMPLETED: "completed", GRANT_COMPLETED: "completed",
  SUSPENDED: "suspended", GRANT_SUSPENDED: "suspended",
  DISCONNECTED: "lost", RESTART: "lost", CLOCK_INCONSISTENT: "lost",
  NO_ACTIVE_GRANT: "none", NO_GRANT: "none",
  MAC_DISCONNECTED: "offline", PREVIEW_OFFLINE: "offline",
  SELECT_CONNECTED_MAC: "select",
  GRANT_CONTEXT_MISMATCH: "otherTask", GRANT_CONTEXT_CHANGED: "otherTask", TASK_CONTEXT_CHANGED: "otherTask", WRONG_TASK: "otherTask",
  DELEGATION_REQUIRED: "delegation", DELEGATION_CONTEXT_MISMATCH: "delegation", LINEAGE_DENIED: "delegation",
  SCOPE_NOT_GRANTED: "scope", SCOPE_DENIED: "scope",
  PERSISTENCE_REJECTED: "persistence",
  VAULT_UNLOCKED: "vault",
  OWNER_DENIED: "denied", DENIED: "denied",
  SERVICE_LIMIT: "serviceLimit", SERVICE_FAILED: "serviceFailed", SERVICE_NOT_FOUND: "serviceMissing",
}

/** One short line for the owner; the reason of an ended grant wins over the bare code. */
export function macErrorLine(error: Pick<MacToolError, "code" | "reason">): string {
  const key = ERROR_KEYS[error.reason] ?? ERROR_KEYS[error.code]
  return key ? translate(`chatTools.mac.errors.${key}`) : translate("chatTools.mac.errors.generic", { code: error.code })
}

const PERSISTENCE_RULE_KEYS: Record<string, string> = {
  "launch-service": "launchService", "launch-directory": "launchDirectory", cron: "cron", "login-item": "loginItem", "detached-job": "detachedJob",
  "scheduled-job": "scheduledJob", "terminal-session": "terminalSession", "ssh-background": "sshBackground", "daemon-keepalive": "daemonKeepalive", "inspection-limit": "inspectionLimit",
}
const STOP_REASON_KEYS: Record<string, string> = { "time-limit": "timeLimit", "run-cancelled": "runCancelled", "access-ended": "accessEnded" }
const resultData = (output: any): Record<string, unknown> => (output?.data && typeof output.data === "object" && !Array.isArray(output.data) ? output.data : {})

/** The Mac's own refusal; a persistence refusal says which rule matched instead of a bare code. */
function refusalLine(refused: Pick<MacToolError, "code" | "reason">, output: any): string {
  const rule = refused.code === "PERSISTENCE_REJECTED" ? resultData(output).rule : undefined
  const key = typeof rule === "string" ? PERSISTENCE_RULE_KEYS[rule] : undefined
  return key ? translate(`chatTools.mac.persistence.${key}`) : macErrorLine(refused)
}
/** A command Gora itself stopped (the time limit, a cancelled run, ended access): the owner is told why, not just an exit code. */
function stoppedLine(output: any): string {
  const data = resultData(output), key = typeof data.stopReason === "string" ? STOP_REASON_KEYS[data.stopReason] : undefined
  if (!key) return ""
  const limit = typeof data.limitMs === "number" ? data.limitMs : 0
  return translate(`chatTools.mac.stopped.${key}`, { minutes: String(Math.max(1, Math.round(limit / 60_000))) })
}

const SERVICE_REASON_KEYS: Record<string, string> = { "access-ended": "accessEnded", "owner-stop": "ownerStop", "agent-stop": "agentStop", "app-quit": "appQuit", "run-cancelled": "runCancelled" }
/** «Запущено на Mac: сервер · порт 8090» / «Остановлено: сервер — по просьбе агента»; null for any other call. */
function serviceLine(op: string, input: any, output: any): { verb: string; target: string } | null {
  if ((op !== "service.start" && op !== "service.stop") || output?.outcome !== "success") return null
  const data = resultData(output), name = oneLine(String(typeof data.name === "string" ? data.name : input?.command?.args?.name ?? ""), 80)
  if (op === "service.start") {
    const port = typeof data.port === "number" ? data.port : undefined
    return { verb: translate("chatTools.mac.service.started"), target: port ? translate("chatTools.mac.service.startedPort", { name, port: String(port) }) : name }
  }
  const key = typeof data.stopReason === "string" ? SERVICE_REASON_KEYS[data.stopReason] : undefined
  return { verb: translate("chatTools.mac.service.stopped"), target: translate("chatTools.mac.service.stoppedWhy", { name, reason: translate(`chatTools.mac.service.reasons.${key ?? "exited"}`) }) }
}

const isScope = (value: unknown): value is Scope => typeof value === "string" && (SCOPES as readonly string[]).includes(value)
const scopeNames = (scopes: unknown, standing = false): string =>
  (Array.isArray(scopes) ? scopes : []).filter(isScope).map((scope) => (standing ? executorStandingScopeShort(scope, translate) : executorScopeShort(scope, translate))).join(", ")

const FAMILIES = new Set(["terminal", "service", "files", "ui", "browser", "preview", "ios", "install"])
const OP_LABELS = new Set([
  "terminal.stdin", "service.list", "service.logs", "service.stop", "files.list", "files.read", "files.stat", "files.mkdir", "files.trash", "files.write", "files.move",
  "ui.click", "ui.move", "ui.scroll", "ui.type", "ui.key", "ui.inspect", "ui.screenshot", "ui.stream.start", "ui.stream.stop",
  "browser.navigate", "browser.click", "browser.type", "browser.screenshot", "preview.exec", "install.run",
])

function commandLine(args: any): string {
  const argv: string[] = Array.isArray(args?.argv) ? args.argv.map(String) : []
  const shell = argv.length === 3 && /(?:^|\/)(?:zsh|bash|sh)$/.test(argv[0]!) && /^-l?c$/.test(argv[1]!)
  return shell ? argv[2]! : argv.join(" ")
}

/** What one operation does, in a line: the command, the path, the address; never typed text or file contents. */
export function macOperationText(op: string, args: any): string {
  const a = args && typeof args === "object" ? args : {}
  if (op === "terminal.spawn") return oneLine(commandLine(a), 200)
  if (op === "service.start") return oneLine(`${typeof a.name === "string" ? a.name : ""}${typeof a.port === "number" ? ` · ${translate("macDock.macExecutor.status.servicePort", { port: String(a.port) })}` : ""}`, 200)
  const label = OP_LABELS.has(op) ? translate(`chatTools.mac.op.${op.replaceAll(".", "_")}`) : op
  let detail = ""
  if (op === "files.move") detail = [a.from, a.to].filter((value) => typeof value === "string").join(" → ")
  else if (op.startsWith("files.")) detail = typeof a.path === "string" ? a.path : ""
  else if (op === "browser.navigate" || op === "preview.exec") detail = typeof a.url === "string" ? a.url : typeof a.action === "string" ? a.action : ""
  else if (op === "browser.click") detail = typeof a.selector === "string" ? a.selector : ""
  else if (op === "ui.key") detail = [...(Array.isArray(a.modifiers) ? a.modifiers : []), a.key].filter((value) => typeof value === "string").join("+")
  else if (op.startsWith("ui.")) detail = typeof a.bundleId === "string" ? a.bundleId : ""
  return oneLine(detail ? `${label}: ${detail}` : label, 200)
}

export interface MacToolText {
  verb: string
  target: string
  /** Plain lines for the details, above the raw call. */
  lines: string[]
  /** The owner's line about a failure; empty when the call did not fail. */
  error: string
}

function timeOf(at: unknown): string {
  return typeof at === "number" && Number.isFinite(at) ? new Date(at).toLocaleTimeString(currentIntlLocale(), { hour: "2-digit", minute: "2-digit" }) : ""
}

/** An access decision in a word: «выдан», «выдан (постоянный доступ)», «отказано», «ждём ответа владельца». */
function decisionText(output: any): string {
  if (output?.decision === "approved") return translate(output.standing === true ? "chatTools.mac.request.grantedStanding" : "chatTools.mac.request.granted")
  if (output?.decision === "denied") return translate("chatTools.mac.request.denied")
  if (output?.pending === true) return translate("chatTools.mac.request.waiting")
  return ""
}

export function describeMacTool(part: any, kind: MacToolKind, isPending: boolean): MacToolText {
  const input = part?.input && typeof part.input === "object" ? part.input : {}
  const raw = stripGoraMcpMeta(unwrapMcpOutput(part?.output ?? part?.result))
  const output: any = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}
  const failure = parseMacToolError(typeof part?.errorText === "string" && part.errorText ? part.errorText : typeof raw === "string" ? raw : "")
  // A command the Mac itself refused comes back as a result with a code, not as a thrown error
  const refused = !failure && (output.outcome === "rejected" || output.outcome === "error" || output.ok === false) && typeof output.code === "string" ? { code: output.code, reason: "" } : null
  const deniedBy = !failure && output.decision === "denied" && typeof output.reasonCode === "string" ? { code: output.reasonCode, reason: "" } : null
  const error = failure ? macErrorLine(failure) : refused ? refusalLine(refused, output) : stoppedLine(output)
  const lines: string[] = []
  const join = (what: string, outcome: string) => (what && outcome ? translate("chatTools.mac.outcome", { what, outcome }) : what || outcome)

  if (kind === "request") {
    const scopes = scopeNames(input.scopes, output.standing === true)
    const duration = typeof input.requestedDurationMs === "number" && input.requestedDurationMs > 0 ? formatLeft(input.requestedDurationMs) : ""
    const what = scopes && duration ? translate("chatTools.mac.request.what", { scopes, duration }) : scopes
    if (typeof input.intent === "string" && input.intent.trim()) lines.push(translate("chatTools.mac.request.intent", { intent: oneLine(input.intent, 300) }))
    const until = output.decision === "approved" ? timeOf(output.deadlineAt) : ""
    if (until) lines.push(translate("chatTools.mac.request.until", { time: until }))
    if (deniedBy && ERROR_KEYS[deniedBy.code] && ERROR_KEYS[deniedBy.code] !== "denied") lines.push(macErrorLine(deniedBy))
    return { verb: translate(isPending ? "chatTools.mac.request.verbPending" : "chatTools.mac.request.verb"), target: join(what, error || decisionText(output)), lines, error }
  }
  if (kind === "command") {
    const op = typeof input.command?.op === "string" ? input.command.op : ""
    const family = op.split(".")[0] ?? ""
    // A service that was stopped on request is not a failure: its stopReason is the answer, not an error.
    const serviceText = failure || refused ? null : serviceLine(op, input, output)
    if (serviceText) return { ...serviceText, lines, error: "" }
    const verb = FAMILIES.has(family) ? translate("chatTools.mac.command.verb", { family: translate(`chatTools.mac.family.${family}`) }) : translate("chatTools.mac.command.verbPlain")
    const exit = output.data && typeof output.data === "object" ? output.data.exitCode : undefined
    if (typeof exit === "number" && exit !== 0) lines.push(translate("chatTools.row.exitCode", { code: exit }))
    if (output.pending === true) lines.push(translate("chatTools.mac.command.running"))
    return { verb, target: join(macOperationText(op, input.command?.args), error), lines, error }
  }
  if (kind === "result") {
    const decision = decisionText(output)
    if (decision && output.pending !== true) return { verb: translate("chatTools.mac.result.access"), target: error || decision, lines, error }
    const state = error || (output.pending === true ? translate("chatTools.mac.result.pending") : output.outcome === "success" ? translate("chatTools.mac.result.done") : "")
    return { verb: translate("chatTools.mac.result.verb"), target: state, lines, error }
  }
  if (kind === "delegate") {
    return { verb: translate("chatTools.mac.delegate.verb"), target: join(scopeNames(input.scopes), error), lines, error }
  }
  const devices = Array.isArray(output.devices) ? output.devices.length : 0
  const grants = Array.isArray(output.grants) ? output.grants.length : 0
  const state = error || (isPending || raw === undefined || raw === null ? "" : output.available === false ? translate("chatTools.mac.status.unavailable") : !devices ? translate("chatTools.mac.status.offline") : translate(grants ? "chatTools.mac.status.onlineAccess" : "chatTools.mac.status.onlineNoAccess"))
  return { verb: translate("chatTools.mac.status.verb"), target: state, lines, error }
}
