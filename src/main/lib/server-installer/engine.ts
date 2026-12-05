/**
 * The provisioning engine (design stage 2, screens 4b-4f). One run installs Gora on one machine over SSH:
 *
 *   scanHostKey -> confirmHostKey -> authorize (password once, or an existing key) -> preflight -> start
 *     -> steps on the host (idempotent, each marks itself in /var/lib/gora-installer/state) -> done
 *     -> connectOwner (this desktop becomes the owner, the admin access is withdrawn)
 *
 * Secrets: the password and the key passphrase exist only as arguments of `authorize` and are never stored
 * (not in `this`, not in state.json, not in a log). The password's only job is to put Gora's own installer key into
 * the admin account; every later command uses that key. The bootstrap code lives in memory until it is redeemed.
 *
 * Long steps run on the host detached from the connection (systemd-run, else setsid) and the engine polls their
 * marks, so a dropped connection or a restart of this app does not stop an installation; `resume()` picks it up.
 */
import { createHash } from "node:crypto"
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import {
  DEFAULT_INSTALL_OPTIONS,
  UNSET_IMAGE_REF,
  detectHostKind,
  evaluateHost,
  parseProbe,
  type HostEvaluation,
  type HostFacts,
  type ImageSource,
  type InstallFailureCode,
  type InstallOptions,
  type InstallSnapshot,
  type InstallStepId,
  type InstallStepState,
  type InstallTarget,
  type InstallerMode,
} from "../../../shared/server-installer"
import { generateKeyPair } from "../servers/keygen"
import { writeKnownHostsFile } from "../servers/known-hosts"
import { knownHostsPath } from "../servers/ssh-args"
import type { InstallerAssets } from "./assets"
import {
  LOG_MARK,
  REMOTE_COMPOSE,
  REMOTE_DIR,
  REMOTE_ENV,
  REMOTE_IMAGE_TAR,
  REMOTE_LOG,
  REMOTE_SCRIPT,
  asAdmin,
  buildEnvFile,
  failureCode,
  installEnv,
  launchStepCommand,
  parseStatus,
  posix,
  redactSecrets,
  shQuote,
  statusCommand,
  stepOutcome,
  uploadCommand,
  validHost,
} from "./remote"
import { classifySshError, type ExecOutcome, type SshAuth, type SshEndpoint, type SshErrorKind, type SshTransport } from "./ssh-transport"

export type InstallerErrorCode =
  | SshErrorKind
  | "invalid-input"
  | "wrong-phase"
  | "no-key-file"
  | "key-not-accepted"
  | "unsupported-host"
  | "no-admin"
  | "image-unset"
  | "no-code"
  | "throttled"
  | "already-installed"

/** The server refused the one-time code (wrong, expired, or none pending): a fresh one may help. */
export function isBootstrapCodeProblem(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (code === "INVALID_BOOTSTRAP_CODE" || code === "NO_BOOTSTRAP_CODE") return true
  const message = error instanceof Error ? error.message : String(error ?? "")
  return /bootstrap code/i.test(message)
}

export class InstallerError extends Error {
  constructor(
    readonly code: InstallerErrorCode,
    message: string,
    readonly retryInMs?: number,
  ) {
    super(message)
    this.name = "InstallerError"
  }
}

export interface EngineConfig {
  image: ImageSource
  /** Public half of the phone-enrollment key; without it the pair helper step is skipped. */
  enrollPublicKey: string | null
}

export interface EngineDeps {
  transport: SshTransport
  /** `<userData>/server-installer`: state.json, keys, known_hosts. Holds no password. */
  dataDir: string
  assets: InstallerAssets
  config: EngineConfig
  deviceLabel?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  log?: (message: string) => void
  pollMs?: number
  /** One step may run this long before the engine calls it stuck (default 45 min; pulls on a slow link are long). */
  stepTimeoutMs?: number
  /** Consecutive lost polls before the run pauses with "connection lost". */
  maxLostPolls?: number
  authLockMs?: number
  /**
   * Download the image of the Gora server this computer is connected to into `destPath` (a docker save stream).
   * Required for the "connected-server" image source; the engine uploads the file and deletes it.
   */
  fetchServerImage?: (ref: string, destPath: string, onProgress: (bytes: number) => void) => Promise<void>
}

export type AuthInput =
  | { mode: "password"; password: string }
  | { mode: "key"; keyFile: string; passphrase?: string }

export interface ConnectInputForOwner {
  sshHost: string
  sshUser: string
  sshPort: number
  identityFile: string
  knownHostsFile: string
  bootstrapCode: string
  deviceLabel: string
}

interface Persisted {
  version: 1
  id: string
  target: InstallTarget
  knownHostsFile: string
  adminKey: { file: string; publicKey: string }
  tunnelKey: { file: string; publicKey: string }
  options: InstallOptions
  steps: InstallStepState[]
  phase: InstallSnapshot["phase"]
  facts: HostFacts | null
  connectHosts: InstallSnapshot["connectHosts"]
  isRoot: boolean
  /** Attach to a Gora that is already there: only the tunnel key and the code are handled, nothing is restarted. */
  existing?: boolean
  /** The image source this run was started with (survives an app restart); absent in older state files. */
  image?: ImageSource
}

const DEFAULT_POLL_MS = 3000
const FAILED_AUTH_LIMIT = 3
const STEP_ORDER: InstallStepId[] = ["apt", "base", "docker", "user", "image", "pair", "tunnel", "compose", "firewall", "keepawake", "tailscale", "harden", "finish"]

export function planSteps(options: InstallOptions, own: boolean): InstallStepId[] {
  return STEP_ORDER.filter((id) => {
    if (id === "firewall") return options.firewall
    if (id === "keepawake") return options.keepAwake && own
    if (id === "tailscale") return options.remoteAccess === "tailscale"
    if (id === "harden") return options.disablePasswordLogin
    return true
  })
}

const hostId = (host: string, port: number) => createHash("sha256").update(`${host}:${port}`).digest("hex").slice(0, 10)

export class ServerInstallerEngine {
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly log: (message: string) => void
  private readonly pollMs: number
  private readonly listeners = new Set<(snapshot: InstallSnapshot) => void>()

  private state: Persisted | null = null
  private pendingKey: { lines: string[]; fingerprints: string[]; changed: boolean } | null = null
  private pending: { host: string; port: number; user: string; mode: InstallerMode } | null = null
  private bootstrapCode: string | null = null
  private logTail: string[] = []
  private tailscaleLoginUrl: string | undefined
  private error: InstallSnapshot["error"]
  private evaluation: HostEvaluation | null = null
  private phase: InstallSnapshot["phase"] = "idle"
  private authFailures = 0
  private lockedUntil = 0
  private cancelled = false
  private imageOverride: ImageSource | null = null
  private running: Promise<void> | null = null
  private abort: AbortController | null = null

  constructor(private readonly deps: EngineDeps) {
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.log = deps.log ?? (() => undefined)
    this.pollMs = deps.pollMs ?? DEFAULT_POLL_MS
  }

  // ── observation ────────────────────────────────────────────────────────────
  onChange(listener: (snapshot: InstallSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot(): InstallSnapshot {
    const state = this.state
    return {
      phase: this.phase,
      target: state?.target ?? (this.pending ? { ...this.pending } : null),
      steps: state ? state.steps.map((step) => ({ ...step })) : [],
      logTail: [...this.logTail],
      facts: state?.facts ?? null,
      evaluation: this.evaluation,
      connectHosts: state?.connectHosts ?? [],
      tailscaleLoginUrl: this.tailscaleLoginUrl,
      rebootRequired: state?.facts?.rebootRequired || undefined,
      existing: state?.existing || undefined,
      error: this.error,
    }
  }

  private emit(): void {
    const snapshot = this.snapshot()
    for (const listener of [...this.listeners]) {
      try { listener(snapshot) } catch { /* a broken listener must not stop the install */ }
    }
  }

  private setPhase(phase: InstallSnapshot["phase"]): void {
    this.phase = phase
    if (this.state) this.state.phase = phase
    this.emit()
  }

  private async persist(): Promise<void> {
    if (!this.state) return
    const file = join(this.deps.dataDir, "state.json")
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, JSON.stringify(this.state, null, 2), { mode: 0o600 })
  }

  private secretsInUse(): string[] {
    return this.bootstrapCode ? [this.bootstrapCode] : []
  }

  // ── 4b/4c: host key ────────────────────────────────────────────────────────
  /** Read the host key without sending any secret. Phase `hostkey` until the owner confirms. */
  async scanHostKey(input: { host: string; port: number; user: string; mode: InstallerMode }): Promise<{ fingerprints: string[]; changed: boolean }> {
    const host = input.host.trim()
    if (!validHost(host) || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
      throw new InstallerError("invalid-input", "Invalid host or port")
    }
    if (!/^[a-z_][a-z0-9_-]{0,31}$/i.test(input.user)) throw new InstallerError("invalid-input", "Invalid user name")
    this.assertIdle()
    let scan
    try {
      scan = await this.deps.transport.scanHostKeys(host, input.port)
    } catch (error) {
      throw new InstallerError("timeout", `The server does not answer at ${host}:${input.port}.`)
    }
    const file = knownHostsPath(this.deps.dataDir, `installer-${hostId(host, input.port)}`)
    let changed = false
    try {
      const previous = (await readFile(file, "utf8")).split(/\r?\n/).filter(Boolean)
      const prevBlobs = new Set(previous.map((line) => line.split(/\s+/)[2]))
      changed = previous.length > 0 && !scan.lines.some((line) => prevBlobs.has(line.split(/\s+/)[2]))
    } catch { /* never pinned */ }
    this.pending = { host, port: input.port, user: input.user, mode: input.mode }
    this.pendingKey = { lines: scan.lines, fingerprints: scan.fingerprints, changed }
    this.state = null
    this.evaluation = null
    this.error = undefined
    this.setPhase("hostkey")
    return { fingerprints: scan.fingerprints, changed }
  }

  /** The owner compared the fingerprint. A changed key stops hard unless the owner says the server was reinstalled. */
  async confirmHostKey(input: { reinstalled?: boolean } = {}): Promise<void> {
    if (!this.pending || !this.pendingKey || this.phase !== "hostkey") throw new InstallerError("wrong-phase", "No host key to confirm")
    if (this.pendingKey.changed && !input.reinstalled) {
      throw new InstallerError("hostkey-changed", "The server fingerprint changed. The connection was stopped.")
    }
    const { host, port, user, mode } = this.pending
    const id = hostId(host, port)
    const file = await writeKnownHostsFile(this.deps.dataDir, `installer-${id}`, this.pendingKey.lines)
    const admin = await this.ensureKey(`${id}-admin`, `gora-install-${host}`)
    const tunnel = await this.ensureKey(`${id}-tunnel`, `gora-${this.deps.deviceLabel ?? "desktop"}`)
    this.state = {
      version: 1,
      id,
      target: { host, port, user, mode },
      knownHostsFile: file,
      adminKey: admin,
      tunnelKey: tunnel,
      options: { ...DEFAULT_INSTALL_OPTIONS },
      steps: [],
      phase: "authorizing",
      facts: null,
      connectHosts: [{ kind: mode === "own" ? "lan" : "ssh", host }],
      isRoot: user === "root",
    }
    this.pendingKey = null
    this.pending = null
    this.setPhase("authorizing")
    await this.persist()
  }

  private async ensureKey(name: string, comment: string): Promise<{ file: string; publicKey: string }> {
    const file = join(this.deps.dataDir, "keys", `${name}_ed25519`)
    try {
      const publicKey = (await readFile(`${file}.pub`, "utf8")).trim()
      await stat(file)
      return { file, publicKey }
    } catch { /* generate */ }
    const pair = await generateKeyPair(comment, { dataDir: this.deps.dataDir })
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, pair.privateKeyPem, { mode: 0o600 })
    await chmod(file, 0o600)
    await writeFile(`${file}.pub`, `${pair.publicKey}\n`, { mode: 0o644 })
    return { file, publicKey: pair.publicKey }
  }

  // ── 4b: access ─────────────────────────────────────────────────────────────
  private endpoint(): SshEndpoint {
    const state = this.requireState()
    return { host: state.target.host, port: state.target.port, user: state.target.user, knownHostsFile: state.knownHostsFile }
  }

  private requireState(): Persisted {
    if (!this.state) throw new InstallerError("wrong-phase", "No server selected")
    return this.state
  }

  private assertIdle(): void {
    if (this.running) throw new InstallerError("wrong-phase", "An installation is in progress")
  }

  private adminAuth(): SshAuth {
    return { identityFile: this.requireState().adminKey.file }
  }

  private async run(command: string, options: Parameters<SshTransport["exec"]>[3] = {}, auth: SshAuth = this.adminAuth()): Promise<ExecOutcome> {
    const outcome = await this.deps.transport.exec(this.endpoint(), auth, command, { signal: this.abort?.signal, ...options })
    return outcome
  }

  private fail(outcome: ExecOutcome, usedPassword: boolean): never {
    const kind = outcome.timedOut ? "timeout" : classifySshError(outcome.stderr || outcome.spawnError || "", usedPassword)
    const target = this.requireState().target
    const messages: Record<string, string> = {
      timeout: `The server does not answer at ${target.host}:${target.port}.`,
      refused: `Port ${target.port} is closed.`,
      dns: `The address ${target.host} could not be resolved.`,
      auth: "Could not sign in: wrong password or key.",
      "password-disabled": "The server does not accept password sign-in. Use a key.",
      passphrase: "The key is protected by a passphrase.",
      "hostkey-changed": "The server fingerprint changed. The connection was stopped.",
      "hostkey-unknown": "The server fingerprint is not confirmed.",
      closed: "The connection was closed by the server.",
    }
    throw new InstallerError(kind, messages[kind] ?? "Could not connect to the server.")
  }

  /**
   * Sign in once with the password (or the owner's own key) and put Gora's installer key into the admin account.
   * The secret is a parameter of this call only. Three wrong attempts pause for 30 seconds.
   */
  async authorize(input: AuthInput): Promise<InstallSnapshot> {
    const state = this.requireState()
    this.assertIdle()
    if (this.now() < this.lockedUntil) {
      throw new InstallerError("throttled", "Too many attempts. Wait a little.", this.lockedUntil - this.now())
    }
    let auth: SshAuth
    if (input.mode === "password") {
      if (!input.password) throw new InstallerError("invalid-input", "Enter the password")
      auth = { password: input.password }
    } else {
      try { await stat(input.keyFile) } catch { throw new InstallerError("no-key-file", "The key file was not found") }
      auth = { identityFile: input.keyFile, passphrase: input.passphrase }
    }
    this.setPhase("authorizing")
    const blob = state.adminKey.publicKey.split(/\s+/)[1] ?? ""
    const script =
      `case "$(uname -s 2>/dev/null)" in Linux) umask 077; mkdir -p "$HOME/.ssh" && touch "$HOME/.ssh/authorized_keys" && ` +
      `{ grep -qF ${shQuote(blob)} "$HOME/.ssh/authorized_keys" || printf '%s\\n' ${shQuote(state.adminKey.publicKey)} >> "$HOME/.ssh/authorized_keys"; } && echo GORA_KEY_OK;; ` +
      `*) echo "GORA_KIND=$(uname -s 2>/dev/null)";; esac`
    const first = await this.run(posix(script), { timeoutMs: 60_000 }, auth)
    const secrets = [input.mode === "password" ? input.password : input.passphrase ?? ""]
    if (first.code !== 0 || (!first.stdout.includes("GORA_KEY_OK") && !first.stdout.includes("GORA_KIND="))) {
      // Windows (cmd/PowerShell) has no `sh`: ask the machine what it is before giving up.
      if (first.code !== 0 && /not recognized|is not recognized|command not found|The system cannot find/i.test(first.stderr + first.stdout)) {
        const ver = await this.run("ver", { timeoutMs: 20_000 }, auth)
        const kind = detectHostKind(ver.stdout)
        if (kind === "windows") return this.unsupportedHost("windows")
      }
      return this.authFailed(first, input.mode === "password", secrets)
    }
    this.authFailures = 0
    const kindLine = /GORA_KIND=(.*)/.exec(first.stdout)
    if (kindLine) {
      const kind = detectHostKind(kindLine[1])
      return this.unsupportedHost(kind === "macos" || kind === "windows" ? kind : "other-linux")
    }
    // The key must work on its own before the password is forgotten.
    const check = await this.run("echo GORA_OK")
    if (check.code !== 0 || !check.stdout.includes("GORA_OK")) {
      throw new InstallerError("key-not-accepted", "The server did not accept the installer key (check the home directory permissions and AuthorizedKeysFile).")
    }
    return this.preflight()
  }

  private authFailed(outcome: ExecOutcome, usedPassword: boolean, secrets: string[]): never {
    const kind = outcome.timedOut ? "timeout" : classifySshError(outcome.stderr || outcome.spawnError || "", usedPassword)
    if (kind === "auth" || kind === "passphrase") {
      this.authFailures += 1
      if (this.authFailures >= FAILED_AUTH_LIMIT) {
        this.authFailures = 0
        this.lockedUntil = this.now() + (this.deps.authLockMs ?? 30_000)
      }
    }
    this.log(`[server-installer] authorize failed: ${kind} ${redactSecrets(outcome.stderr, secrets).slice(0, 200)}`)
    this.setPhase("authorizing")
    return this.fail(outcome, usedPassword)
  }

  private unsupportedHost(os: "macos" | "windows" | "other-linux"): InstallSnapshot {
    const state = this.requireState()
    state.facts = { os, systemd: false, cgroup2: false, internet: true, dockerInstalled: false, busyPorts: [], goraInstalled: false, rebootRequired: false, sleepPossible: false, laptop: false, lanIps: [], tailscale: "absent", cloudflared: false, wireguard: false, isRoot: false, sudoOk: false }
    this.evaluation = evaluateHost(state.facts, { own: state.target.mode === "own" })
    this.setPhase("ready")
    return this.snapshot()
  }

  // ── 4d: check ──────────────────────────────────────────────────────────────
  async preflight(): Promise<InstallSnapshot> {
    const state = this.requireState()
    this.setPhase("checking")
    const who = await this.run(posix(`id -u; if [ "$(id -u)" != 0 ]; then sudo -n true 2>/dev/null && echo SUDO_OK; fi`), { timeoutMs: 30_000 })
    if (who.code !== 0) this.fail(who, false)
    state.isRoot = who.stdout.split(/\r?\n/)[0]?.trim() === "0"
    const sudoOk = who.stdout.includes("SUDO_OK")
    // The probe only reads; without admin rights it still runs as the plain user and the verdict says "no rights".
    const admin = state.isRoot || sudoOk
    const probe = await this.run(admin ? asAdmin(`bash -s -- probe`, state.isRoot) : "bash -s -- probe", { stdin: this.deps.assets.script, timeoutMs: 60_000 })
    if (probe.code !== 0) this.fail(probe, false)
    const facts = parseProbe(probe.stdout, { isRoot: state.isRoot, sudoOk, kind: "other-linux" })
    state.facts = facts
    this.evaluation = evaluateHost(facts, { own: state.target.mode === "own" })
    this.setPhase("ready")
    await this.persist()
    return this.snapshot()
  }

  // ── 4e: install ────────────────────────────────────────────────────────────
  /** Begin the installation. Returns at once; follow `onChange` / `snapshot()`. */
  async start(options: InstallOptions): Promise<void> {
    const state = this.requireState()
    if (this.phase !== "ready" || !this.evaluation) throw new InstallerError("wrong-phase", "Check the server first")
    if (this.evaluation.alreadyInstalled) throw new InstallerError("already-installed", "Gora is already installed on this server")
    if (!this.evaluation.canInstall) throw new InstallerError("unsupported-host", "This machine cannot run Gora")
    const image = this.imageOverride ?? this.deps.config.image
    if (image.ref === UNSET_IMAGE_REF) throw new InstallerError("image-unset", "No server image is configured in this build")
    if (image.kind === "connected-server" && !this.deps.fetchServerImage) throw new InstallerError("image-unset", "This build cannot fetch the image from a Gora server")
    state.image = image
    state.options = { ...options }
    state.steps = planSteps(options, state.target.mode === "own").map((id) => ({ id, status: "pending" }))
    this.error = undefined
    this.cancelled = false
    await this.persist()
    this.launch()
  }

  /** "Подключиться к ней": a Gora already runs here. Add this desktop's restricted tunnel key and read a pending code. */
  async connectExisting(): Promise<void> {
    const state = this.requireState()
    if (this.phase !== "ready" || !this.evaluation?.alreadyInstalled) throw new InstallerError("wrong-phase", "There is no Gora on this server to connect to")
    state.existing = true
    state.options = { ...DEFAULT_INSTALL_OPTIONS }
    state.steps = (["tunnel", "finish"] as const).map((id) => ({ id, status: "pending" as const }))
    this.error = undefined
    this.cancelled = false
    await this.persist()
    this.launch()
  }

  /** Continue from the step that failed or was interrupted (also after a restart of this app, once `resume()` ran). */
  async retry(): Promise<void> {
    const state = this.requireState()
    if (this.running) return
    if (this.phase !== "failed" && this.phase !== "paused") throw new InstallerError("wrong-phase", "Nothing to retry")
    for (const step of state.steps) if (step.status === "failed" || step.status === "running") { step.status = "pending"; step.code = undefined; step.detail = undefined }
    this.error = undefined
    this.cancelled = false
    this.launch()
  }

  /** "Пропустить обновление": mark a failed optional step as skipped. */
  async skip(id: InstallStepId): Promise<void> {
    const state = this.requireState()
    const step = state.steps.find((s) => s.id === id)
    if (!step || !["apt", "tailscale", "keepawake", "firewall", "harden"].includes(id)) throw new InstallerError("wrong-phase", "This step cannot be skipped")
    step.status = "skipped"
    step.code = undefined
    this.error = undefined
    await this.persist()
    if (this.phase === "failed") this.launch()
  }

  /** Stop watching. What is already on the server stays (the dialog says so). */
  cancel(): void {
    this.cancelled = true
    this.abort?.abort()
  }

  private launch(): void {
    this.abort = new AbortController()
    this.running = this.execute().catch((error) => {
      this.error = { code: "step-failed", message: error instanceof Error ? error.message : String(error) }
      this.setPhase("failed")
    }).finally(() => { this.running = null })
  }

  /** Resolves when the current run settles (tests, shutdown). */
  async whenSettled(): Promise<void> {
    await this.running
  }

  private async execute(): Promise<void> {
    const state = this.requireState()
    this.setPhase("running")
    await this.pushAssets()
    for (const step of state.steps) {
      if (step.status === "done" || step.status === "skipped") continue
      if (this.cancelled) return this.pause("cancelled", "Cancelled")
      step.status = "running"
      step.code = undefined
      this.emit()
      await this.persist()
      const result = await this.runStep(step.id)
      if (result === "paused") return
      if (result === "failed") {
        step.status = "failed"
        this.setPhase("failed")
        await this.persist()
        return
      }
      step.status = result === "skipped" ? "skipped" : "done"
      this.emit()
      await this.persist()
    }
    // apt upgrade often installs a new kernel: ask the host again whether it wants a restart (the first probe ran before).
    if (state.options.upgradePackages) {
      const reboot = await this.run(posix("[ -e /var/run/reboot-required ] && echo GORA_REBOOT || true"), { timeoutMs: 20_000 }).catch(() => null)
      if (reboot?.code === 0 && reboot.stdout.includes("GORA_REBOOT") && state.facts) state.facts.rebootRequired = true
    }
    this.setPhase("done")
    await this.persist()
  }

  setServerImageFetcher(fetcher: EngineDeps["fetchServerImage"]): void {
    this.deps.fetchServerImage = fetcher
  }

  private imageOf(state: Persisted): ImageSource {
    return state.image ?? this.imageOverride ?? this.deps.config.image
  }

  /** The image source chosen on the check screen («Дополнительно» or the first available one); used by the next `start`. */
  setImage(source: ImageSource | null): void {
    this.imageOverride = source
  }

  private pause(code: InstallFailureCode, message: string): void {
    this.error = { code, message }
    this.setPhase("paused")
  }

  private async pushAssets(): Promise<void> {
    const state = this.requireState()
    const { isRoot } = state
    const put = async (path: string, mode: string, content: string) => {
      const outcome = await this.run(uploadCommand(path, mode, isRoot), { stdin: content, timeoutMs: 60_000 })
      if (outcome.code !== 0) this.fail(outcome, false)
    }
    const env = buildEnvFile(
      installEnv({
        options: state.options,
        image: this.imageOf(state),
        enrollPublicKey: this.deps.config.enrollPublicKey,
        devicePublicKey: state.tunnelKey.publicKey,
        pairHost: state.target.host,
        sshPort: state.target.port,
        container: state.facts?.container && state.facts.container !== "none" ? state.facts.container : "none",
      }),
    )
    await put(REMOTE_SCRIPT, "0700", this.deps.assets.script)
    await put(REMOTE_COMPOSE, "0644", this.deps.assets.compose)
    for (const [name, content] of Object.entries(this.deps.assets.host)) {
      await put(`${REMOTE_DIR}/host/${name}`, name === "gora-pair-helper.service" ? "0644" : "0755", content)
    }
    await put(REMOTE_ENV, "0600", env)
  }

  /** Runs one step; resolves "done" | "skipped" | "failed" | "paused". Sets `this.error` on failure. */
  private async runStep(id: InstallStepId): Promise<"done" | "skipped" | "failed" | "paused"> {
    const state = this.requireState()
    const step = state.steps.find((s) => s.id === id)!
    const image = this.imageOf(state)
    if (id === "image" && (image.kind === "local-tar" || image.kind === "connected-server")) {
      let tarPath = image.kind === "local-tar" ? image.tarPath : join(this.deps.dataDir, "tmp", "server-image.tar.gz")
      if (image.kind === "connected-server") {
        this.logTail = [`Downloading the image ${image.ref} from the connected Gora server`]
        this.emit()
        try {
          await mkdir(dirname(tarPath), { recursive: true })
          let lastEmit = 0
          await this.deps.fetchServerImage!(image.ref, tarPath, (bytes) => {
            const at = this.now()
            if (at - lastEmit < 1000) return
            lastEmit = at
            this.logTail = [`Downloading the image ${image.ref}: ${Math.round(bytes / 1_048_576)} MB`]
            this.emit()
          })
        } catch (error) {
          await rm(tarPath, { force: true })
          return this.stepFailed(step, "image-download", redactSecrets(error instanceof Error ? error.message : String(error)).slice(-400))
        }
      }
      this.logTail = [`Uploading the image ${image.ref}`]
      this.emit()
      const upload = await this.run(
        asAdmin(posix(`umask 077; mkdir -p ${shQuote(REMOTE_DIR)} && cat > ${shQuote(REMOTE_IMAGE_TAR)}`), state.isRoot),
        { stdinFile: tarPath, timeoutMs: 3 * 60 * 60_000 },
      )
      if (image.kind === "connected-server") await rm(tarPath, { force: true })
      if (upload.code !== 0) return this.stepLost(step, upload)
    }
    if (id === "finish") return this.finishStep(step)

    // After an interruption the step may still be running on the host: watch it instead of starting it twice.
    const before = await this.run(statusCommand(state.isRoot), { timeoutMs: 30_000 })
    const already = before.code === 0 ? stepOutcome(parseStatus(before.stdout), id).state : "pending"
    if (already !== "running" && already !== "done") {
      const launch = await this.run(launchStepCommand(id, state.isRoot), { timeoutMs: 60_000 })
      if (launch.code !== 0 && !/already exists|already loaded/i.test(launch.stderr)) {
        const kind = classifySshError(launch.stderr, false)
        if (kind === "closed" || kind === "timeout" || launch.code === 255 || launch.code === null) return this.lost(step)
      }
    }
    const waitedFor = this.now()
    let lost = 0
    let sawSignal = false
    const timeout = this.deps.stepTimeoutMs ?? 45 * 60_000
    for (;;) {
      if (this.cancelled) { this.pause("cancelled", "Cancelled"); return "paused" }
      await this.sleep(this.pollMs)
      const poll = await this.run(statusCommand(state.isRoot), { timeoutMs: 30_000 })
      if (poll.code !== 0) {
        lost += 1
        if (lost >= (this.deps.maxLostPolls ?? 8)) return this.lost(step)
        await this.sleep(Math.min(15_000, 1000 * 2 ** lost))
        continue
      }
      lost = 0
      const status = parseStatus(poll.stdout)
      this.logTail = status.log.map((line) => redactSecrets(line, this.secretsInUse())).slice(-20)
      const outcome = stepOutcome(status, id)
      if (outcome.state === "running" || outcome.state === "done" || outcome.state === "failed") sawSignal = true
      if (id === "tailscale" && outcome.state === "done") {
        const tail = await this.waitTailscale()
        if (tail === "paused") return "paused"
        if (tail === "failed") { step.detail = "tailscale-login"; return this.stepFailed(step, "step-failed", "Tailscale sign-in was not completed") }
      }
      this.emit()
      if (outcome.state === "done") {
        if (id === "harden") {
          const still = await this.run("echo GORA_OK")
          if (still.code !== 0) {
            await this.run(asAdmin(`bash ${shQuote(REMOTE_SCRIPT)} unharden`, state.isRoot), {}, { identityFile: state.adminKey.file }).catch(() => undefined)
            return this.stepFailed(step, "step-failed", "Key sign-in stopped working after disabling passwords; the change was undone")
          }
        }
        return "done"
      }
      if (outcome.state === "failed") {
        const tail = redactSecrets(status.log.join("\n"), this.secretsInUse())
        const code = failureCode(id, outcome.rc, tail)
        return this.stepFailed(step, code, tail.split("\n").slice(-6).join("\n"))
      }
      if (!sawSignal && this.now() - waitedFor > 60_000) return this.stepFailed(step, "not-started", "The step did not start on the server")
      if (this.now() - waitedFor > timeout) return this.stepFailed(step, "step-failed", "The step took too long")
    }
  }

  private stepFailed(step: InstallStepState, code: InstallFailureCode, detail: string): "failed" {
    step.code = code
    step.detail = detail
    this.error = { code, message: detail }
    return "failed"
  }

  private lost(step: InstallStepState): "paused" {
    step.status = "running"
    this.pause("connection-lost", "The connection to the server was lost. The installation on the server continues.")
    return "paused"
  }

  private stepLost(step: InstallStepState, outcome: ExecOutcome): "paused" | "failed" {
    const kind = outcome.timedOut ? "timeout" : classifySshError(outcome.stderr, false)
    if (kind === "closed" || kind === "timeout" || outcome.code === 255 || outcome.code === null) return this.lost(step)
    return this.stepFailed(step, "image-download", redactSecrets(outcome.stderr).slice(-400))
  }

  /** Wait for the owner to approve the Tailscale login, then record the tailnet address as a way to connect. */
  private async waitTailscale(): Promise<"ok" | "failed" | "paused"> {
    const state = this.requireState()
    const deadline = this.now() + 15 * 60_000
    while (this.now() < deadline) {
      if (this.cancelled) { this.pause("cancelled", "Cancelled"); return "paused" }
      const out = await this.run(asAdmin(`bash ${shQuote(REMOTE_SCRIPT)} tailscale-status`, state.isRoot), { timeoutMs: 30_000 })
      if (out.code !== 0) { await this.sleep(this.pollMs); continue }
      const map = new Map(out.stdout.split(/\r?\n/).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)] as const))
      this.tailscaleLoginUrl = map.get("url") || undefined
      this.emit()
      if (map.get("state") === "Running") {
        this.tailscaleLoginUrl = undefined
        const name = map.get("dns") || map.get("ip") || ""
        if (name) {
          state.connectHosts = [...state.connectHosts.filter((h) => h.kind !== "tailscale"), { kind: "tailscale", host: name }]
          if (map.get("ip") && map.get("ip") !== name) state.connectHosts.push({ kind: "tailscale", host: map.get("ip")! })
          await this.aliasKnownHost(name)
          if (map.get("ip")) await this.aliasKnownHost(map.get("ip")!)
        }
        this.emit()
        return "ok"
      }
      await this.sleep(this.pollMs)
    }
    return "failed"
  }

  /** The same host key under another name (tailnet name, IP), so the tunnel can use it with strict checking. */
  private async aliasKnownHost(alias: string): Promise<void> {
    const state = this.requireState()
    if (!validHost(alias)) return
    const text = await readFile(state.knownHostsFile, "utf8")
    const lines = text.split(/\r?\n/).filter(Boolean)
    const port = state.target.port
    const extra = lines
      .map((line) => line.split(/\s+/))
      .filter((fields) => fields.length >= 3)
      .map(([, type, blob]) => `${port === 22 ? alias : `[${alias}]:${port}`} ${type} ${blob}`)
    const merged = [...new Set([...lines, ...extra])]
    await writeKnownHostsFile(this.deps.dataDir, `installer-${state.id}`, merged)
  }

  // ── 4f: finish ─────────────────────────────────────────────────────────────
  private async finishStep(step: InstallStepState): Promise<"done" | "failed" | "paused"> {
    const state = this.requireState()
    const script = (args: string) => asAdmin(`bash ${shQuote(REMOTE_SCRIPT)} ${args}`, state.isRoot)
    let code = ""
    for (let attempt = 0; attempt < 12 && !code; attempt++) {
      const read = await this.run(script("read-code"), { timeoutMs: 30_000 })
      if (read.code === 0 && read.stdout.trim()) code = read.stdout.trim().split(/\r?\n/)[0]
      else if (read.code !== 0 && read.code !== 1) return this.lost(step)
      else await this.sleep(this.pollMs)
    }
    if (!code && state.existing) {
      return this.stepFailed(step, "no-code", "The server has no pending connection code; issue a new one on the server")
    }
    if (!code) {
      // A fresh server issues a code on its first start; if it was missed (10 minute life), starting it again issues a new one.
      await this.run(asAdmin(posix(`docker restart gora-server >/dev/null 2>&1`), state.isRoot), { timeoutMs: 120_000 })
      for (let attempt = 0; attempt < 20 && !code; attempt++) {
        await this.sleep(this.pollMs)
        const read = await this.run(script("read-code"), { timeoutMs: 30_000 })
        if (read.code === 0 && read.stdout.trim()) code = read.stdout.trim().split(/\r?\n/)[0]
      }
    }
    if (!code) return this.stepFailed(step, "not-started", "The server did not issue a connection code")
    this.bootstrapCode = code
    await this.run(script("complete"), { timeoutMs: 30_000 })
    return "done"
  }

  /** Connect this desktop as the owner, then withdraw admin access and remove the installer scripts from the host. */
  async connectOwner<T>(connect: (input: ConnectInputForOwner) => Promise<T>, hostKind?: "ssh" | "lan" | "tailscale", hostName?: string): Promise<T> {
    const state = this.requireState()
    if (this.phase !== "done") throw new InstallerError("wrong-phase", "The server is not ready")
    const chosen = (hostName && state.connectHosts.find((h) => h.host === hostName)) || state.connectHosts.find((h) => h.kind === hostKind) || state.connectHosts[0]
    const attempt = (bootstrapCode: string) =>
      connect({
        sshHost: chosen.host,
        sshUser: "gora-tunnel",
        sshPort: state.target.port,
        identityFile: state.tunnelKey.file,
        knownHostsFile: state.knownHostsFile,
        bootstrapCode,
        deviceLabel: this.deps.deviceLabel ?? "Gora desktop",
      })
    // The code lives only in memory and for 10 minutes on the server: after a restart of the app, or a long pause on
    // «Готово», take it from the server again (the admin key is still here until the owner is connected).
    if (!this.bootstrapCode) this.bootstrapCode = await this.issueCode()
    let result: T
    try {
      result = await attempt(this.bootstrapCode)
    } catch (error) {
      if (!isBootstrapCodeProblem(error)) throw error
      this.bootstrapCode = await this.issueCode(this.bootstrapCode)
      result = await attempt(this.bootstrapCode)
    }
    this.bootstrapCode = null
    await this.closeAdminAccess()
    return result
  }

  /**
   * A one-time connection code from the server: the pending one if it is still there (and is not `stale`), else
   * gora-server is restarted, which issues a new one on start.
   */
  private async issueCode(stale?: string): Promise<string> {
    const state = this.requireState()
    const script = (args: string) => asAdmin(`bash ${shQuote(REMOTE_SCRIPT)} ${args}`, state.isRoot)
    const read = async () => {
      const out = await this.run(script("read-code"), { timeoutMs: 30_000 })
      const code = out.code === 0 ? (out.stdout.trim().split(/\r?\n/)[0] ?? "").trim() : ""
      return code && code !== stale ? code : ""
    }
    let code = stale ? "" : await read()
    if (!code) {
      await this.run(asAdmin(posix(`docker restart gora-server >/dev/null 2>&1`), state.isRoot), { timeoutMs: 120_000 })
      for (let attempt = 0; attempt < 20 && !code; attempt++) {
        await this.sleep(this.pollMs)
        code = await read()
      }
    }
    if (!code) throw new InstallerError("other", "The server did not issue a new connection code; try again in a minute")
    return code
  }

  /** The app keeps no admin access to the server: remove the installer key there and here, delete the scripts. */
  private async closeAdminAccess(): Promise<void> {
    const state = this.requireState()
    const blob = state.adminKey.publicKey.split(/\s+/)[1] ?? ""
    await this.run(asAdmin(`bash ${shQuote(REMOTE_SCRIPT)} cleanup`, state.isRoot), { timeoutMs: 30_000 }).catch(() => undefined)
    await this.run(posix(`f="$HOME/.ssh/authorized_keys"; [ -f "$f" ] && grep -vF ${shQuote(blob)} "$f" > "$f.gora" ; [ -f "$f.gora" ] && cat "$f.gora" > "$f" && rm -f "$f.gora"; echo done`), { timeoutMs: 30_000 }).catch(() => undefined)
    await rm(state.adminKey.file, { force: true })
    await rm(`${state.adminKey.file}.pub`, { force: true })
    await rm(join(this.deps.dataDir, "state.json"), { force: true })
    this.state = null
    this.phase = "idle"
    this.evaluation = null
    this.emit()
  }

  /** Reboot the machine (the design always asks first). */
  async reboot(): Promise<void> {
    const state = this.requireState()
    await this.run(asAdmin(posix(`nohup sh -c 'sleep 2; systemctl reboot' >/dev/null 2>&1 &`), state.isRoot), { timeoutMs: 30_000 })
    if (state.facts) state.facts.rebootRequired = false
    this.emit()
  }

  /** Full host log, secrets removed (the "Показать журнал" / "Скопировать журнал" button). */
  async fullLog(lines = 400): Promise<string[]> {
    const state = this.requireState()
    const out = await this.run(asAdmin(posix(`tail -n ${Math.min(2000, Math.max(10, lines))} ${shQuote(REMOTE_LOG)} 2>/dev/null; echo`), state.isRoot), { timeoutMs: 30_000 })
    return redactSecrets(out.stdout.replace(LOG_MARK, ""), this.secretsInUse()).split(/\r?\n/).filter(Boolean)
  }

  /** "Вернуть как было": remove what the installer created (containers, /srv/gora, users, firewall rules). Admin access needed. */
  async rollback(): Promise<void> {
    const state = this.requireState()
    if (state.existing) throw new InstallerError("wrong-phase", "This run only connected to a Gora that was already here; there is nothing of ours to undo")
    this.assertIdle()
    const probe = await this.run("echo GORA_OK")
    if (probe.code !== 0 || !probe.stdout.includes("GORA_OK")) throw new InstallerError("auth", "Sign in as administrator again to undo the installation")
    this.setPhase("rolling-back")
    await this.pushAssets()
    const outcome = await this.run(asAdmin(`bash ${shQuote(REMOTE_SCRIPT)} rollback`, state.isRoot), { timeoutMs: 15 * 60_000 })
    if (outcome.code !== 0) {
      this.error = { code: "step-failed", message: redactSecrets(outcome.stderr).slice(-300) }
      this.setPhase("failed")
      return
    }
    state.steps = []
    await this.closeAdminAccess()
    this.phase = "rolled-back"
    this.emit()
  }

  // ── resume after a restart of the app ──────────────────────────────────────
  /** What an unfinished installation looks like (for «Установка на X не завершена»). No secrets. */
  async resumeInfo(): Promise<{ host: string; port: number; user: string; mode: InstallerMode; done: number; total: number; finished?: boolean } | null> {
    try {
      const saved = JSON.parse(await readFile(join(this.deps.dataDir, "state.json"), "utf8")) as Persisted
      if (saved.version !== 1 || !saved.steps.length || saved.phase === "idle") return null
      // A run that finished but whose owner was never connected (the app restarted on «Готово») is offered too, as finished:
      // the installer opens straight on «Готово» and «Продолжить» takes a fresh code from the server.
      return { host: saved.target.host, port: saved.target.port, user: saved.target.user, mode: saved.target.mode, done: saved.steps.filter((s) => s.status === "done" || s.status === "skipped").length, total: saved.steps.length, ...(saved.phase === "done" ? { finished: true } : {}) }
    } catch {
      return null
    }
  }

  /** Load the unfinished run. The installer key is still on the server, so no password is needed. */
  async resume(): Promise<InstallSnapshot> {
    const saved = JSON.parse(await readFile(join(this.deps.dataDir, "state.json"), "utf8")) as Persisted
    this.state = saved
    this.evaluation = saved.facts ? evaluateHost(saved.facts, { own: saved.target.mode === "own" }) : null
    const probe = await this.run("echo GORA_OK")
    if (probe.code !== 0 || !probe.stdout.includes("GORA_OK")) {
      this.setPhase("authorizing")
      this.error = { code: "step-failed", message: "Sign in again to continue" }
      return this.snapshot()
    }
    this.error = undefined
    this.phase = saved.phase === "done" ? "done" : "paused"
    if (this.phase === "paused") this.error = { code: "connection-lost", message: "The installation was interrupted. Continue to pick it up." }
    this.emit()
    return this.snapshot()
  }

  async discardResume(): Promise<void> {
    await rm(join(this.deps.dataDir, "state.json"), { force: true })
    this.state = null
    this.phase = "idle"
    this.evaluation = null
    this.error = undefined
    this.emit()
  }

  /** Forget the current selection (back to the first screen). Nothing on the server changes. */
  reset(): void {
    this.cancel()
    this.state = null
    this.pending = null
    this.pendingKey = null
    this.bootstrapCode = null
    this.evaluation = null
    this.error = undefined
    this.logTail = []
    this.phase = "idle"
    this.emit()
  }
}
