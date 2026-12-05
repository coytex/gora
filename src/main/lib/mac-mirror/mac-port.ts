/**
 * The Mac side of an apply: `MacFilesPort` over the server's executor client. Commands run under a grant that covers
 * the mirror's Mac folder (`files.rw`, folder root, mode rw): a standing grant of the owner, or the one this feature asked
 * for itself. No grant, no Mac, an unconfirmed «Стоп» or an ended grant are never errors of a file: they make the work
 * wait (`MacWaiting`) and it continues by itself.
 */
import type { ExecutorEndpoint } from "../../../server/mac-executor/endpoint"
import type { ExecutorCommandInput } from "../../../server/mac-executor/client"
import { randomUUID } from "node:crypto"
import { isStandingGrant } from "../../../shared/executor-protocol"
import type { CommandResult } from "../../../shared/executor-protocol/wire"
import { MIRROR_MAX_FILE_BYTES } from "../../../shared/mac-mirror"
import { MacOutdated, MacRefusal, MacWaiting, type MacFilesPort, type MacStat } from "./apply"

/** Grant codes after which the work waits instead of failing. */
const ADMISSION_CODES = new Set(["NO_GRANT", "GRANT_EXPIRED", "GRANT_REVOKED", "GRANT_COMPLETED", "GRANT_SUSPENDED", "COMMAND_LIMIT"])
const WAIT_CODES = new Set(["NO_GRANT", "GRANT_EXPIRED", "GRANT_REVOKED", "GRANT_COMPLETED", "GRANT_SUSPENDED", "STALE_SESSION", "OWNER_HANDOFF", "COMMAND_LIMIT", "EXECUTION_DEADLINE", "DISCONNECTED"])

/** Identifier of the access requests this feature makes (`taskId`), so only its own grants are used besides standing ones. */
export const MIRROR_TASK_PREFIX = "mac-mirror-"

function within(path: string, root: string): boolean {
  const prefix = root.replace(/\/+$/, "")
  return path === prefix || path.startsWith(`${prefix}/`)
}

/** Length of the longest rw root of the grant that holds `macRoot` (0: none): the narrower the grant, the less it can reach. */
function reachOf(grant: { fileRoots?: readonly { path: string; mode: string }[] }, macRoot: string): number {
  return Math.max(0, ...(grant.fileRoots ?? []).filter((root) => root.mode === "rw" && within(macRoot, root.path)).map((root) => root.path.replace(/\/+$/, "").length))
}

/** A live grant of this Mac that lets the server write inside `macRoot`: standing, or asked for by this feature. The narrowest one wins. */
export function findMirrorGrant(endpoint: Pick<ExecutorEndpoint, "ledger">, deviceId: string, macRoot: string) {
  const usable = endpoint.ledger.listGrants().filter((entry) => {
    const grant = entry.grant
    if (entry.state !== "active" || grant.deviceId !== deviceId || !grant.scopes.includes("files.rw")) return false
    if (reachOf(grant, macRoot) === 0) return false
    return isStandingGrant(grant) || grant.taskId.startsWith(MIRROR_TASK_PREFIX)
  })
  return usable.sort((a, b) => reachOf(b.grant, macRoot) - reachOf(a.grant, macRoot))[0]
}

function codeOf(result: CommandResult): string {
  const detail = result.data && typeof result.data === "object" ? (result.data as { code?: unknown }).code : undefined
  return typeof result.code === "string" ? result.code : typeof detail === "string" ? detail : result.outcome
}

export function createExecutorMacPort(options: { endpoint: Pick<ExecutorEndpoint, "ledger" | "listDevices" | "clientFor" | "stopPending">; deviceId: string; macRoot: string }): MacFilesPort {
  const { endpoint, deviceId, macRoot } = options

  function grant() {
    const device = endpoint.listDevices().find((d) => d.deviceId === deviceId)
    if (!device?.connected) throw new MacWaiting("offline", true)
    if (endpoint.stopPending?.(deviceId)) throw new MacWaiting("stopped", true)
    const found = findMirrorGrant(endpoint, deviceId, macRoot)
    if (!found) throw new MacWaiting("no-access", true)
    return found.grant
  }

  async function run(op: string, args: Record<string, unknown>, scope: "files.rw" | "terminal" = "files.rw"): Promise<CommandResult> {
    const granted = grant()
    let pending: Promise<CommandResult>
    try {
      // Every Mac call of the mirror is strict: no link anywhere below the grant root, and never outside the mirrored folder, even under a
      // wider standing grant. (An older Mac app does not know these arguments and rejects the command: see `probe`.)
      pending = endpoint.clientFor(deviceId).runCommand({ grantId: granted.grantId, scope, op, args: op.startsWith("files.") ? { ...args, noSymlinks: true, confineTo: macRoot } : args, agentPath: granted.lineageRoot } as ExecutorCommandInput)
    } catch {
      // The client refused to start the command (no link): nothing was sent
      throw new MacWaiting("offline", true)
    }
    let result: CommandResult
    try {
      result = await pending
    } catch {
      throw new MacWaiting("offline")
    }
    if (result.outcome === "success") return result
    const code = codeOf(result)
    // An unknown outcome (cut connection, cancelled) is never taken for a result: the next look at the file decides
    if (result.outcome === "UNKNOWN_OUTCOME" || result.outcome === "ABORTED") throw new MacWaiting(code === "REVOKED" || code === "GRANT_REVOKED" ? "stopped" : "offline")
    // Refused at admission by the server's own grant ledger: the command never left the server
    const admission = result.outcome === "rejected" && ADMISSION_CODES.has(code)
    if (WAIT_CODES.has(code)) throw new MacWaiting(code === "NO_GRANT" || code === "GRANT_EXPIRED" || code === "GRANT_COMPLETED" ? "no-access" : code === "GRANT_REVOKED" ? "stopped" : "offline", admission)
    throw new MacRefusal(code)
  }

  const data = (result: CommandResult) => (result.data && typeof result.data === "object" ? (result.data as Record<string, unknown>) : {})

  const notFound = async <T>(work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work()
    } catch (error) {
      if (error instanceof MacRefusal && error.code === "NOT_FOUND") return null
      throw error
    }
  }

  /**
   * Does the Mac app guard writes itself? One harmless command only a current app understands: a trash with a hash guard (and, added
   * by `run`, noSymlinks and confineTo) on a name that cannot exist. A current app answers «not found»; an older one rejects the
   * arguments, and then nothing is written at all.
   */
  let probed = false
  async function probe(): Promise<void> {
    if (probed) return
    try {
      await run("files.trash", { path: `${macRoot}/.gora-probe-${randomUUID()}`, ifMatchSha256: "0".repeat(64) })
    } catch (error) {
      if (error instanceof MacRefusal && error.code !== "NOT_FOUND" && error.code !== "PATH_OUTSIDE_ROOTS") throw new MacOutdated()
      if (!(error instanceof MacRefusal)) throw error
    }
    probed = true
  }

  return {
    async ready() {
      grant()
      await probe()
    },
    async stat(abs): Promise<MacStat | null> {
      return notFound(async () => {
        const out = data(await run("files.stat", { path: abs }))
        const type = out.type === "file" || out.type === "directory" ? out.type : "other"
        return { type, size: typeof out.size === "number" ? out.size : 0 }
      })
    },
    async read(abs) {
      const st = await this.stat(abs)
      if (!st) return null
      if (st.type !== "file") throw new MacRefusal("UNSUPPORTED_FILE_TYPE")
      if (st.size > MIRROR_MAX_FILE_BYTES) throw new MacRefusal("LIMIT_EXCEEDED")
      if (st.size === 0) return Buffer.alloc(0)
      return notFound(async () => {
        const out = data(await run("files.read", { path: abs, offset: 0, length: st.size }))
        return Buffer.from(typeof out.content === "string" ? out.content : "", "base64url")
      })
    },
    async write(abs, bytes, opts) {
      await run("files.write", { path: abs, content: bytes.toString("base64url"), atomic: opts.atomic, ...(opts.createOnly ? { createOnly: true } : {}), ...(opts.ifMatchSha256 ? { ifMatchSha256: opts.ifMatchSha256 } : {}), ...(opts.mode !== undefined ? { mode: opts.mode & 0o777 } : {}) })
    },
    async mkdir(abs) {
      await run("files.mkdir", { path: abs })
    },
    async trash(abs, opts) {
      await run("files.trash", { path: abs, ...(opts?.ifMatchSha256 ? { ifMatchSha256: opts.ifMatchSha256 } : {}) })
    },
  }
}
