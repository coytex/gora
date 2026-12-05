/** Trusted failure metadata only. No native text, arbitrary property or user
 * identifier is stored. Stderr patterns are hints, never proven causes. */
const MAX_COUNTER = 0x7fffffff
export const PRIVATE_STDERR_SCAN_LIMIT = 64 * 1024
const TAIL_BYTES = 512
const signals = new Set(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP", "SIGABRT", "SIGSEGV", "SIGBUS", "SIGILL", "SIGPIPE", "SIGQUIT", "SIGTRAP", "SIGXCPU", "SIGXFSZ"] as const)
const errnos = new Set(["ENOENT", "EACCES", "EPERM", "ETIMEDOUT", "ENOBUFS"] as const)
const rejectedItems = new Set(["command_execution", "file_change", "mcp_tool_call", "collab_tool_call", "web_search", "todo_list", "error"] as const)
type Signal = "none" | "other" | (typeof signals extends Set<infer T> ? T : never)
type Errno = "none" | "other" | (typeof errnos extends Set<infer T> ? T : never)
type RejectedItem = "none" | "unknown" | (typeof rejectedItems extends Set<infer T> ? T : never)
type Flag = "malformedJson" | "nativeError" | "turnFailed" | "toolRejected" | "outputLimited"
type Hint = "none" | "unknown" | "ambiguous" | "arguments" | "configuration" | "authentication" | "model" | "network" | "filesystem"
type Evidence = "none" | "unknown" | "stderr-pattern" | "native-error-pattern" | "both-patterns" | "conflicting-patterns"
type ErrorCode = "PRIVATE_PROVIDER_FAILED" | "PRIVATE_PROVIDER_START_FAILED" | "PRIVATE_EXECUTION_CANCELLED"
export interface PrivateCodexFailureDiagnostic {
  readonly version: 2
  readonly exitCode: number
  readonly signal: Signal
  readonly spawnErrno: Errno
  readonly stdoutBytes: number
  readonly stderrBytes: number
  readonly stderrTruncated: boolean
  readonly stderrHint: Hint
  readonly stderrArguments: boolean
  readonly stderrConfiguration: boolean
  readonly stderrAuthentication: boolean
  readonly stderrModel: boolean
  readonly stderrNetwork: boolean
  readonly stderrFilesystem: boolean
  readonly nativeErrorBytes: number
  readonly nativeErrorTruncated: boolean
  readonly nativeErrorHint: Hint
  readonly nativeErrorArguments: boolean
  readonly nativeErrorConfiguration: boolean
  readonly nativeErrorAuthentication: boolean
  readonly nativeErrorModel: boolean
  readonly nativeErrorNetwork: boolean
  readonly nativeErrorFilesystem: boolean
  readonly hintEvidence: Evidence
  readonly malformedJson: boolean
  readonly nativeError: boolean
  readonly turnFailed: boolean
  readonly toolRejected: boolean
  readonly rejectedItemType: RejectedItem
  readonly itemErrorBytes: number
  readonly itemErrorTruncated: boolean
  readonly itemErrorHint: Hint
  readonly itemErrorArguments: boolean
  readonly itemErrorConfiguration: boolean
  readonly itemErrorAuthentication: boolean
  readonly itemErrorModel: boolean
  readonly itemErrorNetwork: boolean
  readonly itemErrorFilesystem: boolean
  readonly itemErrorModelRerouted: boolean
  readonly outputLimited: boolean
  readonly turnCompleted: boolean
  readonly finalPresent: boolean
  readonly aborted: boolean
  readonly diagnosticCollectionFailed: boolean
}
const failures = new WeakMap<Error, Readonly<PrivateCodexFailureDiagnostic>>()
/** Lookup by actual error identity. Nothing is attached to its public fields. */
export function getPrivateCodexFailureDiagnostic(error: unknown): Readonly<PrivateCodexFailureDiagnostic> | null {
  return error instanceof Error ? failures.get(error) ?? null : null
}
const add = (value: number, amount: number) => Math.min(MAX_COUNTER, value + (Number.isFinite(amount) && amount > 0 ? Math.min(MAX_COUNTER, Math.floor(amount)) : 0))

export function createPrivateCodexDiagnostics() {
  let stdoutBytes = 0, stderrBytes = 0, scanned = 0, nativeErrorBytes = 0, nativeScanned = 0, tail = Buffer.alloc(0), closed = false
  let rejectedItemType: RejectedItem = "none", itemErrorBytes = 0, itemErrorModelRerouted = false
  let spawnErrno: Errno = "none", diagnosticCollectionFailed = false
  const flags = { malformedJson: false, nativeError: false, turnFailed: false, toolRejected: false, outputLimited: false }
  const hints = { arguments: false, configuration: false, authentication: false, model: false, network: false, filesystem: false }
  const nativeHints = { arguments: false, configuration: false, authentication: false, model: false, network: false, filesystem: false }
  const itemHints = { arguments: false, configuration: false, authentication: false, model: false, network: false, filesystem: false }
  const classify = (text: string, target: typeof hints) => {
    target.arguments ||= /unexpected argument|unrecognized (?:argument|option)|unknown (?:argument|option)/i.test(text)
    target.configuration ||= /configuration|config(?:uration)?[ .:_-]+(?:error|key|value|file)|invalid type|unknown variant|unknown field|toml/i.test(text)
    target.authentication ||= /unauthorized|authentication|not logged in|login required|invalid api key/i.test(text)
    target.model ||= /model_not_found|unsupported model|model.{0,96}(?:not found|not available|does not exist|not supported)/i.test(text)
    target.network ||= /connection|network|dns|timed? ?out/i.test(text)
    target.filesystem ||= /permission denied|os error [0-9]+|no such file or directory|read.only file system|not a directory/i.test(text)
  }
  const dispose = () => { tail.fill(0); tail = Buffer.alloc(0); closed = true }
  const tracker = {
    stdout(bytes: number) { if (!closed) stdoutBytes = add(stdoutBytes, bytes) },
    flag(flag: Flag) { if (!closed) flags[flag] = true },
    /** First rejected exec item only. In native0.160.1, item.error includes
     * warnings AND model-reroute notices; these hints never authorize a run. */
    rejectedItem(type: unknown, message: unknown) {
      if (closed || rejectedItemType !== "none") return
      let owned: Buffer | undefined
      try {
        rejectedItemType = typeof type === "string" && rejectedItems.has(type as never) ? type as RejectedItem : "unknown"
        if (type !== "error" || typeof message !== "string") return
        itemErrorBytes = add(itemErrorBytes, Buffer.byteLength(message))
        owned = Buffer.from(message.slice(0, PRIVATE_STDERR_SCAN_LIMIT))
        const text = owned.subarray(0, PRIVATE_STDERR_SCAN_LIMIT).toString("utf8")
        classify(text, itemHints)
        // Exact native JSONL ModelRerouted formatter prefix, not arbitrary
        // nested message/model fields. The selected model remains unchanged.
        itemErrorModelRerouted = /^model rerouted:/i.test(text)
        itemHints.model ||= itemErrorModelRerouted
      } catch { diagnosticCollectionFailed = true }
      finally { owned?.fill(0) }
    },
    spawnError(error: unknown) {
      try {
        const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined
        spawnErrno = typeof code === "string" && errnos.has(code as never) ? code as Errno : "other"
      } catch { spawnErrno = "other"; diagnosticCollectionFailed = true }
    },
    stderr(chunk: unknown) {
      if (closed) return
      let combined: Buffer | undefined, owned: Buffer | undefined
      try {
        const bytes = Buffer.isBuffer(chunk) ? chunk : typeof chunk === "string" ? (owned = Buffer.from(chunk)) : Buffer.alloc(0)
        stderrBytes = add(stderrBytes, bytes.length)
        const take = Math.min(bytes.length, PRIVATE_STDERR_SCAN_LIMIT - scanned)
        if (take <= 0) return
        scanned += take
        combined = Buffer.concat([tail, bytes.subarray(0, take)])
        // This temporary JS string is never retained or logged. Only owned
        // byte buffers can be overwritten; JS strings cannot promise erasure.
        const text = combined.toString("utf8")
        classify(text, hints)
        tail.fill(0)
        tail = Buffer.from(combined.subarray(Math.max(0, combined.length - TAIL_BYTES)))
      } catch { diagnosticCollectionFailed = true; tail.fill(0); tail = Buffer.alloc(0) }
      finally { combined?.fill(0); owned?.fill(0) }
    },
    /** Only the two exact exec error-message string fields call this. */
    nativeErrorMessage(message: unknown) {
      if (closed || typeof message !== "string") return
      let owned: Buffer | undefined
      try {
        nativeErrorBytes = add(nativeErrorBytes, Buffer.byteLength(message))
        const remaining = PRIVATE_STDERR_SCAN_LIMIT - nativeScanned
        if (remaining <= 0) return
        owned = Buffer.from(message.slice(0, remaining))
        const part = owned.subarray(0, remaining)
        nativeScanned += part.length
        classify(part.toString("utf8"), nativeHints)
      } catch { diagnosticCollectionFailed = true }
      finally { owned?.fill(0) }
    },
    finish(code: number | null, signal: string | null, turnCompleted: boolean, finalPresent: boolean, aborted: boolean): Readonly<PrivateCodexFailureDiagnostic> {
      try {
        const matches = (Object.keys(hints) as Array<keyof typeof hints>).filter(key => hints[key])
        const stderrHint: Hint = matches.length > 1 ? "ambiguous" : matches[0] ?? (stderrBytes ? "unknown" : "none")
        const nativeMatches = (Object.keys(nativeHints) as Array<keyof typeof hints>).filter(key => nativeHints[key])
        const nativeErrorHint: Hint = nativeMatches.length > 1 ? "ambiguous" : nativeMatches[0] ?? (nativeErrorBytes ? "unknown" : "none")
        const combined = new Set([...matches, ...nativeMatches])
        const itemMatches = (Object.keys(itemHints) as Array<keyof typeof itemHints>).filter(key => itemHints[key])
        const itemErrorHint: Hint = itemMatches.length > 1 ? "ambiguous" : itemMatches[0] ?? (itemErrorBytes ? "unknown" : "none")
        const hintEvidence: Evidence = combined.size > 1 ? "conflicting-patterns" : matches.length && nativeMatches.length ? "both-patterns"
          : nativeMatches.length ? "native-error-pattern" : matches.length ? "stderr-pattern" : stderrBytes || nativeErrorBytes ? "unknown" : "none"
        return Object.freeze({
          version: 2,
          exitCode: typeof code === "number" && Number.isInteger(code) && code >= 0 && code <= 255 ? code : -1,
          signal: signal === null ? "none" : signals.has(signal as never) ? signal as Signal : "other",
          spawnErrno, stdoutBytes, stderrBytes, stderrTruncated: stderrBytes > PRIVATE_STDERR_SCAN_LIMIT, stderrHint,
          stderrArguments: hints.arguments, stderrConfiguration: hints.configuration,
          stderrAuthentication: hints.authentication, stderrModel: hints.model,
          stderrNetwork: hints.network, stderrFilesystem: hints.filesystem,
          nativeErrorBytes, nativeErrorTruncated: nativeErrorBytes > PRIVATE_STDERR_SCAN_LIMIT, nativeErrorHint,
          nativeErrorArguments: nativeHints.arguments, nativeErrorConfiguration: nativeHints.configuration,
          nativeErrorAuthentication: nativeHints.authentication, nativeErrorModel: nativeHints.model,
          nativeErrorNetwork: nativeHints.network, nativeErrorFilesystem: nativeHints.filesystem, hintEvidence,
          malformedJson: flags.malformedJson, nativeError: flags.nativeError, turnFailed: flags.turnFailed,
          toolRejected: flags.toolRejected, outputLimited: flags.outputLimited,
          rejectedItemType, itemErrorBytes, itemErrorTruncated: itemErrorBytes > PRIVATE_STDERR_SCAN_LIMIT, itemErrorHint,
          itemErrorArguments: itemHints.arguments, itemErrorConfiguration: itemHints.configuration,
          itemErrorAuthentication: itemHints.authentication, itemErrorModel: itemHints.model,
          itemErrorNetwork: itemHints.network, itemErrorFilesystem: itemHints.filesystem, itemErrorModelRerouted,
          turnCompleted, finalPresent, aborted, diagnosticCollectionFailed,
        })
      } finally { dispose() }
    },
    dispose,
  }
  return tracker
}

export function privateCodexFailure(code: ErrorCode, tracker: ReturnType<typeof createPrivateCodexDiagnostics>,
  close: { code: number | null; signal: string | null; completed: boolean; finalPresent: boolean; aborted: boolean }): Error {
  const error = new Error(code)
  try { failures.set(error, tracker.finish(close.code, close.signal, close.completed, close.finalPresent, close.aborted)) }
  catch { /* Metadata must not alter the original failure result. */ }
  finally { try { tracker.dispose() } catch { /* Diagnostic cleanup cannot replace the provider error. */ } }
  return error
}
