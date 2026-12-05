import { randomUUID } from "node:crypto"
import {
  appendBounded,
  extractDeviceCode,
  extractUrls,
  redactSecrets,
  stripAnsi,
} from "./terminal-text"

/**
 * Runs provider CLIs (Claude `setup-token`, `codex login --device-auth`,
 * `kimi login`, installers, ACP terminal-auth commands) inside a hidden
 * pseudo-terminal so sign-in happens in the app: the renderer polls the
 * session, shows the URL/code, and can send input (an OAuth code) back to the
 * process. In server mode the manager lives on the server next to the
 * credential store; the view it publishes never carries a credential
 * (`redactSecrets`), and opening a URL is the device's job
 * (`providerConnect.openUrl`, a split procedure).
 */

export type LoginSessionState = "running" | "success" | "error" | "cancelled"

export interface LoginSessionView {
  id: string
  kind: string
  providerKey: string
  title: string
  command: string
  state: LoginSessionState
  /** ANSI-stripped tail of the output. */
  output: string
  urls: string[]
  deviceCode: string | null
  error: string | null
  exitCode: number | null
  startedAt: number
  finishedAt: number | null
}

export interface PtyLike {
  onData(listener: (data: string) => void): unknown
  onExit(listener: (event: { exitCode: number }) => void): unknown
  write(data: string): void
  kill(signal?: string): void
}

export type PtySpawner = (
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; cols: number; rows: number },
) => PtyLike

export interface CompletionCheck {
  /** Raw output including escape sequences. */
  raw: string
  /** ANSI-stripped output. */
  text: string
}

export interface StartLoginSessionOptions {
  kind: string
  providerKey: string
  title: string
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
  timeoutMs?: number
  /** Open the first URL the process prints in the system browser. */
  openFirstUrl?: boolean
  /**
   * Called on every output chunk. Return a non-null value once the flow is
   * complete (e.g. a token was printed); `onComplete` then persists it.
   */
  detect?: (check: CompletionCheck) => string | null
  onComplete?: (value: string) => Promise<void> | void
  /** Return an error message to fail the session while the CLI keeps waiting. */
  detectError?: (check: CompletionCheck) => string | null
  /** Decide success when the process exits without `detect` firing. */
  onExit?: (exitCode: number, check: CompletionCheck) => Promise<string | null> | string | null
  /** Runs after a successful session (status refresh, cache busting). */
  onSuccess?: () => Promise<void> | void
}

interface InternalSession {
  view: LoginSessionView
  raw: string
  pty: PtyLike | null
  timer: ReturnType<typeof setTimeout> | null
  openedUrl: boolean
  completing: boolean
  options: StartLoginSessionOptions
}

const FINISHED_TTL_MS = 10 * 60_000
const DEFAULT_TIMEOUT_MS = 10 * 60_000
const VIEW_OUTPUT_CHARS = 12_000

export class LoginSessionManager {
  readonly #sessions = new Map<string, InternalSession>()
  readonly #spawn: PtySpawner
  readonly #openExternal: (url: string) => Promise<void> | void
  readonly #listeners = new Set<(view: LoginSessionView) => void>()

  constructor(options: {
    spawn: PtySpawner
    openExternal: (url: string) => Promise<void> | void
  }) {
    this.#spawn = options.spawn
    this.#openExternal = options.openExternal
  }

  subscribe(listener: (view: LoginSessionView) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  start(options: StartLoginSessionOptions): LoginSessionView {
    this.#prune()
    // One live flow per provider: a new attempt replaces the old one.
    for (const session of this.#sessions.values()) {
      if (session.view.providerKey === options.providerKey && session.view.state === "running") {
        this.#finish(session, "cancelled", "Replaced by a new attempt.")
      }
    }

    const id = randomUUID()
    const session: InternalSession = {
      view: {
        id,
        kind: options.kind,
        providerKey: options.providerKey,
        title: options.title,
        command: [options.command, ...options.args].join(" "),
        state: "running",
        output: "",
        urls: [],
        deviceCode: null,
        error: null,
        exitCode: null,
        startedAt: Date.now(),
        finishedAt: null,
      },
      raw: "",
      pty: null,
      timer: null,
      openedUrl: false,
      completing: false,
      options,
    }
    this.#sessions.set(id, session)

    try {
      session.pty = this.#spawn(options.command, options.args, {
        cwd: options.cwd,
        env: options.env,
        // Wide terminal so URLs and tokens are never wrapped.
        cols: 400,
        rows: 50,
      })
    } catch (error) {
      this.#finish(
        session,
        "error",
        `Could not start \`${options.command}\`: ${error instanceof Error ? error.message : String(error)}`,
      )
      return { ...session.view }
    }

    session.pty.onData((data) => this.#handleData(session, data))
    session.pty.onExit(({ exitCode }) => void this.#handleExit(session, exitCode))
    session.timer = setTimeout(() => {
      if (session.view.state === "running") {
        this.#finish(session, "error", "Sign-in timed out. Try again.")
      }
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)

    return { ...session.view }
  }

  get(id: string): LoginSessionView | null {
    const session = this.#sessions.get(id)
    return session ? { ...session.view } : null
  }

  /** Latest session for a provider (running first), for re-attaching UI. */
  latestFor(providerKey: string): LoginSessionView | null {
    let latest: InternalSession | null = null
    for (const session of this.#sessions.values()) {
      if (session.view.providerKey !== providerKey) continue
      if (!latest || session.view.startedAt >= latest.view.startedAt) latest = session
    }
    return latest ? { ...latest.view } : null
  }

  /** Send a line of input (e.g. a pasted OAuth code) followed by Enter. */
  sendInput(id: string, text: string, submit = true): boolean {
    const session = this.#sessions.get(id)
    if (!session?.pty || session.view.state !== "running") return false
    session.pty.write(text)
    if (submit) {
      // Some TUIs treat a pasted line + CR in one chunk as a paste only.
      setTimeout(() => session.pty?.write("\r"), 80)
    }
    return true
  }

  cancel(id: string): boolean {
    const session = this.#sessions.get(id)
    if (!session || session.view.state !== "running") return false
    this.#finish(session, "cancelled", null)
    return true
  }

  cancelAll(): void {
    for (const session of this.#sessions.values()) {
      if (session.view.state === "running") this.#finish(session, "cancelled", null)
    }
  }

  #check(session: InternalSession): CompletionCheck {
    return { raw: session.raw, text: stripAnsi(session.raw) }
  }

  #handleData(session: InternalSession, data: string): void {
    if (session.view.state !== "running") return
    session.raw = appendBounded(session.raw, data, 256_000)
    const check = this.#check(session)
    // The view leaves this process (renderer, or a device in server mode):
    // a token the CLI echoes is stored by `onComplete`, never shown.
    session.view.output = redactSecrets(check.text).slice(-VIEW_OUTPUT_CHARS)
    session.view.urls = extractUrls(session.raw).slice(0, 8)
    session.view.deviceCode = extractDeviceCode(check.text) ?? session.view.deviceCode

    if (session.options.openFirstUrl && !session.openedUrl && session.view.urls[0]) {
      session.openedUrl = true
      void Promise.resolve(this.#openExternal(session.view.urls[0])).catch(() => undefined)
    }

    if (session.options.detect && !session.completing) {
      const value = session.options.detect(check)
      if (value) void this.#complete(session, value)
    }
    if (session.options.detectError && !session.completing) {
      const error = session.options.detectError(check)
      if (error) this.#finish(session, "error", error)
    }
    this.#emit(session)
  }

  async #complete(session: InternalSession, value: string): Promise<void> {
    session.completing = true
    try {
      await session.options.onComplete?.(value)
      this.#finish(session, "success", null)
    } catch (error) {
      this.#finish(session, "error", error instanceof Error ? error.message : String(error))
    }
  }

  async #handleExit(session: InternalSession, exitCode: number): Promise<void> {
    session.view.exitCode = exitCode
    if (session.view.state !== "running" || session.completing) return
    const check = this.#check(session)
    try {
      if (session.options.onExit) {
        const error = await session.options.onExit(exitCode, check)
        this.#finish(session, error ? "error" : "success", error)
      } else if (exitCode === 0) {
        this.#finish(session, "success", null)
      } else {
        this.#finish(session, "error", lastMeaningfulLine(check.text) ?? `Exited with code ${exitCode}.`)
      }
    } catch (error) {
      this.#finish(session, "error", error instanceof Error ? error.message : String(error))
    }
  }

  #finish(session: InternalSession, state: LoginSessionState, error: string | null): void {
    if (session.view.state !== "running") return
    session.view.state = state
    session.view.error = error === null ? null : redactSecrets(error)
    session.view.finishedAt = Date.now()
    if (session.timer) clearTimeout(session.timer)
    session.timer = null
    const pty = session.pty
    session.pty = null
    try {
      pty?.kill()
    } catch {
      // Already exited.
    }
    if (state === "success" && session.options.onSuccess) {
      void Promise.resolve(session.options.onSuccess()).catch(() => undefined)
    }
    this.#emit(session)
  }

  #emit(session: InternalSession): void {
    const view = { ...session.view }
    for (const listener of this.#listeners) listener(view)
  }

  #prune(): void {
    const now = Date.now()
    for (const [id, session] of this.#sessions) {
      if (session.view.finishedAt && now - session.view.finishedAt > FINISHED_TTL_MS) {
        this.#sessions.delete(id)
      }
    }
  }
}

export function lastMeaningfulLine(text: string): string | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 3 && /[a-z]/i.test(line))
  return lines.at(-1) ?? null
}
