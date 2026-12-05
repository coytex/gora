/**
 * One short `codex app-server` session to read the ChatGPT plan's rate limits
 * (`account/rateLimits/read`) and the account (`account/read`). The protocol
 * is newline-delimited JSON-RPC without the `jsonrpc` field (what codex-acp
 * speaks to the same binary). The ACP adapter keeps these numbers to itself,
 * so Gora asks the binary directly.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"

export interface CodexAppServerReading {
  rateLimits: unknown
  account: { type: string | null; email: string | null; planType: string | null } | null
}

export interface CodexAppServerOptions {
  command: string
  args?: string[]
  env: NodeJS.ProcessEnv
  timeoutMs?: number
  clientVersion: string
  /** Test seam. */
  spawnProcess?: (command: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams
}

export class CodexAppServerError extends Error {
  constructor(message: string, readonly code: number | null = null) {
    super(message)
    this.name = "CodexAppServerError"
  }
}

/** Codex answers -32600 "authentication required" when no ChatGPT login is present. */
export const isCodexSignedOutError = (error: unknown): boolean =>
  error instanceof CodexAppServerError && /authentication required|not logged in|login/i.test(error.message)

export function readCodexRateLimits(options: CodexAppServerOptions): Promise<CodexAppServerReading> {
  const start = options.spawnProcess ?? ((command, args, env) => spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }))
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = start(options.command, options.args ?? ["app-server"], options.env)
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }
    let settled = false
    let buffer = ""
    let rateLimits: unknown = undefined
    let account: CodexAppServerReading["account"] | undefined = undefined
    const finish = (error: Error | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.stdin.end() } catch { /* already closed */ }
      try { child.kill() } catch { /* already gone */ }
      if (error) reject(error)
      else resolve({ rateLimits, account: account ?? null })
    }
    const timer = setTimeout(() => finish(new CodexAppServerError("codex app-server did not answer in time")), options.timeoutMs ?? 20_000)
    const send = (message: Record<string, unknown>) => {
      try { child.stdin.write(`${JSON.stringify(message)}\n`) } catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
    }
    const maybeDone = () => {
      if (rateLimits !== undefined && account !== undefined) finish(null)
    }
    const onMessage = (message: Record<string, any>) => {
      if (message.id === 1) {
        if (message.error) { finish(new CodexAppServerError(String(message.error.message ?? "initialize failed"), message.error.code ?? null)); return }
        send({ method: "initialized" })
        send({ id: 2, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } })
        send({ id: 3, method: "account/read", params: { refreshToken: false } })
        return
      }
      if (message.id === 2) {
        if (message.error) { finish(new CodexAppServerError(String(message.error.message ?? "rate limits unavailable"), message.error.code ?? null)); return }
        rateLimits = message.result ?? null
        maybeDone()
        return
      }
      if (message.id === 3) {
        const raw = message.result?.account
        account = raw && typeof raw === "object"
          ? { type: typeof raw.type === "string" ? raw.type : null, email: typeof raw.email === "string" ? raw.email : null, planType: typeof raw.planType === "string" ? raw.planType : null }
          : null
        maybeDone()
      }
    }
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8")
      let newline = buffer.indexOf("\n")
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf("\n")
        if (!line.startsWith("{")) continue
        try { onMessage(JSON.parse(line)) } catch { /* not a protocol line */ }
      }
    })
    child.stderr.on("data", () => { /* drained; codex logs warnings here */ })
    child.once("error", (error) => finish(error))
    child.once("exit", (code) => finish(new CodexAppServerError(`codex app-server exited (${code ?? "signal"})`)))
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "gora-limits", title: "Gora", version: options.clientVersion }, capabilities: { experimentalApi: true } } })
  })
}
