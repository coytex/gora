import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { homedir } from "node:os"
import { isDemoMode } from "../demo"

/**
 * The one Agent Client Protocol probe: checks whether an ACP agent starts,
 * which sign-in methods it offers, whether it is already signed in (a
 * `session/new` that does not fail with "auth required") and which models
 * that session advertises. Used for Kimi and custom agents (Settings →
 * Providers) and for Cursor (lib/provider-runtime.ts).
 */

export interface AcpTerminalAuth {
  command: string
  args: string[]
  env: Record<string, string>
}

export interface AcpAuthMethod {
  id: string
  name: string
  description: string | null
  /** Set when the agent wants its login run in a terminal (Zed convention). */
  terminal: AcpTerminalAuth | null
}

export interface AcpProbeModel {
  modelId: string
  name: string
}

export interface AcpProbeResult {
  ok: boolean
  /** True when `session/new` succeeded, false when it asked for auth, null when not checked. */
  authenticated: boolean | null
  agentName: string | null
  agentVersion: string | null
  authMethods: AcpAuthMethod[]
  /** `session/new` → `models.availableModels`, when the agent advertises them. */
  models: AcpProbeModel[]
  error: string | null
  durationMs: number
  /** The raw `initialize` answer (capability negotiation reads it). */
  init?: unknown
  /** The raw `session/new` answer, when the agent let the probe in. */
  session?: unknown
}

export interface AcpLaunch {
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
}

export type AcpSpawn = (command: string, args: string[], options: { cwd: string; env: Record<string, string> }) => ChildProcess

const AUTH_REQUIRED_CODE = -32000
const AUTH_ERROR_RE = /auth(?:entication)?\s+required|not\s+(?:authenticated|logged\s+in)|unauthori[sz]ed|please\s+log\s*in|\/login/i

type Pending = { resolve: (value: unknown) => void; reject: (error: AcpRpcError) => void }

export class AcpRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
  ) {
    super(message)
    this.name = "AcpRpcError"
  }
}

class AcpConnection {
  readonly #child: ChildProcess
  readonly #pending = new Map<number, Pending>()
  #nextId = 1
  #buffer = ""
  #stderr = ""
  #closed: string | null = null

  constructor(child: ChildProcess) {
    this.#child = child
    // Writing to a child that already exited emits EPIPE on stdin; without a
    // listener that becomes an uncaught exception in the main process.
    child.stdin?.on("error", (error) => this.#close(error.message))
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", (chunk: string) => this.#onData(chunk))
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-4_000)
    })
    child.on("error", (error) => this.#close(error.message))
    child.on("exit", (code) => this.#close(`exited with code ${code ?? "?"}`))
  }

  get stderrTail(): string {
    return this.#stderr.trim().split("\n").slice(-3).join("\n")
  }

  request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.#closed) return Promise.reject(new AcpRpcError(this.#closedMessage(), null))
    const id = this.#nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new AcpRpcError(`${method} timed out`, null))
      }, timeoutMs)
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.#write({ jsonrpc: "2.0", id, method, params })
    })
  }

  dispose(): void {
    this.#close("closed")
    try {
      this.#child.stdin?.end()
      this.#child.kill()
    } catch {
      // Already gone.
    }
  }

  #write(message: unknown): void {
    try {
      this.#child.stdin?.write(`${JSON.stringify(message)}\n`)
    } catch (error) {
      this.#close(error instanceof Error ? error.message : String(error))
    }
  }

  #onData(chunk: string): void {
    this.#buffer += chunk
    let newline: number
    while ((newline = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, newline).trim()
      this.#buffer = this.#buffer.slice(newline + 1)
      if (!line) continue
      let message: any
      try {
        message = JSON.parse(line)
      } catch {
        continue // Agents sometimes log to stdout; ignore non-JSON lines.
      }
      this.#onMessage(message)
    }
  }

  #onMessage(message: any): void {
    if (message && typeof message.id === "number" && ("result" in message || "error" in message)) {
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      if (message.error) {
        const data = message.error.data
        const detail =
          (data && typeof data === "object" && typeof data.message === "string" && data.message) ||
          (typeof data === "string" && data) ||
          ""
        const text = [message.error.message, detail].filter(Boolean).join(": ")
        pending.reject(new AcpRpcError(text || "Agent error", typeof message.error.code === "number" ? message.error.code : null))
      } else {
        pending.resolve(message.result)
      }
      return
    }
    // Requests from the agent (fs, permissions, terminals): this probe offers none.
    if (message && message.id !== undefined && typeof message.method === "string") {
      this.#write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Not supported during connection check" } })
    }
  }

  #closedMessage(): string {
    const tail = this.stderrTail
    return tail ? `Agent ${this.#closed}: ${tail}` : `Agent ${this.#closed}`
  }

  #close(reason: string): void {
    if (this.#closed) return
    this.#closed = reason
    const error = new AcpRpcError(this.#closedMessage(), null)
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
  }
}

function defaultSpawn(command: string, args: string[], options: { cwd: string; env: Record<string, string> }): ChildProcess {
  return nodeSpawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    shell: process.platform === "win32",
    windowsHide: true,
  })
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {}
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") out[key] = entry
  }
  return out
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []
}

/** Normalizes `session/new.models.availableModels`. */
export function parseSessionModels(session: unknown): AcpProbeModel[] {
  const raw = (session as { models?: { availableModels?: unknown } } | null)?.models?.availableModels
  if (Array.isArray(raw)) {
    const models = raw
      .map((model: any) => ({ modelId: String(model?.modelId ?? "").trim(), name: String(model?.name ?? "").trim() }))
      .filter((model) => model.modelId)
    if (models.length) return models
  }
  // OpenCode and other config-option agents: the `model` option's choices.
  const options = (session as { configOptions?: unknown } | null)?.configOptions
  const option = Array.isArray(options) ? options.find((o: any) => o?.category === "model" || o?.id === "model") : undefined
  if (!option || !Array.isArray((option as any).options)) return []
  return (option as any).options
    .map((choice: any) => ({ modelId: String(choice?.value ?? "").trim(), name: String(choice?.name ?? choice?.value ?? "").trim() }))
    .filter((model: AcpProbeModel) => model.modelId)
}

/** Normalizes `initialize.authMethods`, including terminal-auth variants. */
export function parseAuthMethods(raw: unknown, agentCommand: string): AcpAuthMethod[] {
  if (!Array.isArray(raw)) return []
  const methods: AcpAuthMethod[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const method = entry as Record<string, any>
    const id = typeof method.id === "string" ? method.id : null
    if (!id) continue
    let terminal: AcpTerminalAuth | null = null
    const meta = method._meta?.["terminal-auth"]
    if (meta && typeof meta === "object" && typeof meta.command === "string") {
      terminal = { command: meta.command, args: stringArray(meta.args), env: stringRecord(meta.env) }
    } else if (method.type === "terminal") {
      terminal = { command: agentCommand, args: stringArray(method.args), env: stringRecord(method.env) }
    }
    methods.push({
      id,
      name: typeof method.name === "string" && method.name ? method.name : id,
      description: typeof method.description === "string" ? method.description : null,
      terminal,
    })
  }
  return methods
}

async function withConnection<T>(
  launch: AcpLaunch,
  spawnFn: AcpSpawn,
  run: (connection: AcpConnection) => Promise<T>,
): Promise<T> {
  const child = spawnFn(launch.command, launch.args, {
    cwd: launch.cwd ?? homedir(),
    env: launch.env,
  })
  const connection = new AcpConnection(child)
  try {
    return await run(connection)
  } finally {
    connection.dispose()
  }
}

async function initialize(connection: AcpConnection, timeoutMs: number): Promise<any> {
  return (await connection.request(
    "initialize",
    {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "gora", version: "1" },
    },
    timeoutMs,
  )) as any
}

export async function probeAcpAgent(
  launch: AcpLaunch,
  options: { spawn?: AcpSpawn; timeoutMs?: number; checkSession?: boolean } = {},
): Promise<AcpProbeResult> {
  const started = Date.now()
  const timeoutMs = options.timeoutMs ?? 30_000
  const result: AcpProbeResult = {
    ok: false,
    authenticated: null,
    agentName: null,
    agentVersion: null,
    authMethods: [],
    models: [],
    error: null,
    durationMs: 0,
  }
  // Demo mode: no agent process is spawned.
  if (isDemoMode()) return { ...result, error: "Not available in the Gora demo." }
  try {
    await withConnection(launch, options.spawn ?? defaultSpawn, async (connection) => {
      const init = await initialize(connection, timeoutMs)
      result.init = init
      result.agentName = typeof init?.agentInfo?.title === "string"
        ? init.agentInfo.title
        : typeof init?.agentInfo?.name === "string"
          ? init.agentInfo.name
          : null
      result.agentVersion = typeof init?.agentInfo?.version === "string" ? init.agentInfo.version : null
      result.authMethods = parseAuthMethods(init?.authMethods, launch.command)
      result.ok = true
      if (options.checkSession === false) return
      try {
        const session = await connection.request("session/new", { cwd: launch.cwd ?? homedir(), mcpServers: [] }, timeoutMs)
        result.authenticated = true
        result.session = session
        result.models = parseSessionModels(session)
      } catch (error) {
        if (error instanceof AcpRpcError && (error.code === AUTH_REQUIRED_CODE || AUTH_ERROR_RE.test(error.message))) {
          result.authenticated = false
        } else {
          throw error
        }
      }
    })
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }
  result.durationMs = Date.now() - started
  return result
}

/**
 * Runs ACP `authenticate` for a non-terminal method (e.g. browser OAuth or an
 * env-var API key the agent reads itself). Waits for the agent to finish.
 */
export async function authenticateAcpAgent(
  launch: AcpLaunch,
  methodId: string,
  options: { spawn?: AcpSpawn; timeoutMs?: number } = {},
): Promise<{ ok: boolean; error: string | null }> {
  if (isDemoMode()) return { ok: false, error: "Not available in the Gora demo." }
  try {
    await withConnection(launch, options.spawn ?? defaultSpawn, async (connection) => {
      await initialize(connection, 30_000)
      await connection.request("authenticate", { methodId }, options.timeoutMs ?? 5 * 60_000)
    })
    return { ok: true, error: null }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
