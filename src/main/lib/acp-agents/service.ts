/**
 * The runtime side of the ACP agent registry: the real wiring of the binary
 * manager (kv state, the profile's `acp-agents` folder, npm / download
 * install, the handshake probe), where an agent's executable comes from, the
 * status Settings shows, and the check that records an agent's capabilities.
 * Pure data lives in specs.ts; the engine definitions (engines/acp) read this.
 */
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { spawn } from "node:child_process"
import type { AcpAgentSpec, AcpAgentStatus } from "../../../shared/acp-agent-spec"
import { getRuntime } from "../../runtime"
import { kv } from "../db/kv"
import { getProviderCredentialService } from "../provider-credentials"
import { probeAcpAgent, type AcpProbeResult } from "../provider-connect/acp-probe"
import { buildExtendedPath } from "../platform"
import { getClaudeShellEnvironment } from "../claude/env"
import { authStateOf, readStoredEnv, storedEnvKeys } from "./auth"
import { createAcpBinaryManager, normalizeBinaryState, type AcpBinaryManager } from "./binary"
import { installAcpBinary } from "./binary-install"
import { capsFingerprint, readAcpCaps, recordAuthRequired, recordInitialize, recordSession } from "./capabilities"
import { ACP_SPECS, installRecipeFor } from "./specs"

export const acpAgentsRoot = () => join(getRuntime().host.paths.profileRoot, "acp-agents")

const STATE_KEY = (specId: string) => `acp_bin:${specId}`

/** The environment agents are looked for in: the process env, the login shell's (its PATH wins) and an extended PATH. */
export function defaultSpecEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value
  try {
    for (const [key, value] of Object.entries(getClaudeShellEnvironment())) if (typeof value === "string") env[key] = value
  } catch {
    // The shell environment is best effort.
  }
  env.PATH = buildExtendedPath(env.PATH)
  return env
}

/** The environment an agent runs and is probed in: the default one plus the stored values of its spec. */
export function specRuntimeEnv(spec: AcpAgentSpec): Record<string, string> {
  return { ...defaultSpecEnv(), ...readStoredEnv(spec.id) }
}

function runVersion(binary: string, args: string[], env: Record<string, string>): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(binary, args, { env, stdio: ["ignore", "pipe", "ignore"] })
    let out = ""
    child.stdout.on("data", (chunk) => { out = (out + chunk).slice(0, 2_000) })
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(null) }, 20_000)
    child.on("error", () => { clearTimeout(timer); resolve(null) })
    child.on("close", (code) => { clearTimeout(timer); resolve(code === 0 ? out.trim().split("\n")[0] ?? "" : null) })
  })
}

let manager: AcpBinaryManager | null = null

export function getAcpBinaryManager(): AcpBinaryManager {
  manager ??= createAcpBinaryManager({
    root: acpAgentsRoot(),
    platform: `${process.platform}-${process.arch}`,
    readState: (id) => normalizeBinaryState(kv.getJson(STATE_KEY(id))),
    writeState: (id, state) => kv.setJson(STATE_KEY(id), state),
    install: (spec, recipe, dir) => installAcpBinary(spec, recipe, dir),
    async probe(spec, binary) {
      const env = specRuntimeEnv(spec)
      const version = await runVersion(binary, spec.launch.versionArgs ?? ["--version"], env)
      if (version === null) throw new Error(`${spec.launch.bin} --version failed`)
      // The handshake only (no account needed): the agent must speak ACP on the way it is launched.
      const result = await probeAcpAgent({ command: binary, args: spec.launch.args, env, cwd: homedir() }, { checkSession: false, timeoutMs: 30_000 })
      if (!result.ok) throw new Error(result.error ?? "the ACP handshake failed")
      recordInitialize(spec.providerId, result.init, capsFingerprint([binary, ...spec.launch.args]))
      return { version: result.agentVersion ?? version }
    },
    onChanged: () => {
      try { getProviderCredentialService().notifyExternalChange() } catch { /* the credential service is optional in tests */ }
    },
    now: () => Date.now(),
  })
  return manager
}

export type SpecCommand = { command: string; args: string[]; source: "managed" | "path" | "npx"; version: string | null }

function candidateNames(spec: AcpAgentSpec): string[] {
  const names = [spec.launch.bin, ...(spec.launch.binFallbacks ?? [])]
  return process.platform === "win32" ? names.flatMap((n) => [n, `${n}.cmd`, `${n}.exe`]) : names
}

/** Where a spec agent's executable comes from: the managed install, a binary on PATH, else a pinned `npx` run (npm recipes only). */
export function resolveSpecCommand(spec: AcpAgentSpec, env: Record<string, string | undefined> = defaultSpecEnv(), exists: (path: string) => boolean = existsSync): SpecCommand | null {
  // No profile open (tests, early startup): no managed install.
  let managed: { path: string; version: string } | null = null
  try { managed = getAcpBinaryManager().resolve(spec.id) } catch { managed = null }
  if (managed) return { command: managed.path, args: [...spec.launch.args], source: "managed", version: managed.version }
  const pathValue = env.PATH || env.Path || ""
  for (const dir of [...pathValue.split(delimiter), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]) {
    if (!dir) continue
    for (const name of candidateNames(spec)) {
      const full = join(dir, name)
      if (exists(full)) return { command: full, args: [...spec.launch.args], source: "path", version: null }
    }
  }
  const recipe = spec.install.find((r) => r.kind === "npm")
  if (recipe && recipe.kind === "npm") {
    return { command: process.platform === "win32" ? "npx.cmd" : "npx", args: ["-y", `${recipe.pkg}@${recipe.version}`, ...spec.launch.args], source: "npx", version: recipe.version }
  }
  return null
}

/** True when the agent's executable is on this machine (managed or PATH; a bare `npx` fallback does not count as installed). */
export function specInstalled(spec: AcpAgentSpec, env?: Record<string, string | undefined>): boolean {
  const found = resolveSpecCommand(spec, env)
  return Boolean(found && found.source !== "npx")
}

export function specStatus(spec: AcpAgentSpec, options: { openRouter?: boolean } = {}): AcpAgentStatus {
  const binary = getAcpBinaryManager().status(spec)
  const found = resolveSpecCommand(spec)
  const stored = storedEnvKeys(spec)
  return {
    id: spec.id,
    providerId: spec.providerId,
    label: spec.label,
    brand: spec.brand,
    costKind: spec.costKind,
    source: found?.source ?? "missing",
    activeVersion: found?.version ?? null,
    pinnedVersion: binary.pinnedVersion,
    updateAvailable: binary.updateAvailable && found?.source === "managed",
    installable: binary.installable,
    downloaded: binary.downloaded,
    previousVersion: binary.previousVersion,
    auth: authStateOf(spec, options),
    authOptional: spec.authOptional === true,
    authOptions: spec.auth.map((option) => ({
      id: option.id,
      kind: option.kind,
      hasLogin: option.kind === "login" && Boolean(option.loginArgs),
      fields: (option.env ?? []).map((field) => ({ key: field.key, secret: field.secret, optional: field.optional === true, set: stored.has(field.key) })),
    })),
    caps: readAcpCaps(spec.providerId),
    job: binary.job,
    builtin: !spec.providerId.startsWith("acp:"),
  }
}

export function allSpecStatuses(options: { openRouter?: boolean } = {}): AcpAgentStatus[] {
  return ACP_SPECS.map((spec) => specStatus(spec, options))
}

/**
 * Starts the agent, asks `initialize` and `session/new`, and records what it
 * said (capabilities, modes, models, whether it let us in). No prompt is sent.
 */
export async function checkSpecAgent(spec: AcpAgentSpec): Promise<AcpProbeResult> {
  const found = resolveSpecCommand(spec)
  if (!found) throw new Error(`${spec.label} is not installed.`)
  const env = specRuntimeEnv(spec)
  const result = await probeAcpAgent({ command: found.command, args: found.args, env, cwd: homedir() }, { timeoutMs: 45_000 })
  if (result.ok) {
    recordInitialize(spec.providerId, result.init, capsFingerprint([found.command, ...found.args]))
    if (result.authenticated === true) recordSession(spec.providerId, result.session)
    else if (result.authenticated === false) recordAuthRequired(spec.providerId)
  }
  return result
}

export interface DiscoveredModels {
  models: Array<{ id: string; name: string; reasoning?: import("../../../shared/model-config").ReasoningCapability }>
  defaultModelId: string | null
  stale: boolean
}

/** A record newer than this is not refreshed for the catalog. */
export const MODELS_FRESH_MS = 6 * 60 * 60_000
/** A check that found nothing is not repeated sooner than this. */
export const DISCOVERY_RETRY_MS = 2 * 60_000
const discoveryAttempts = new Map<string, number>()
const discoveryRuns = new Map<string, Promise<unknown>>()

/**
 * The models an agent offers, from what it said (capability record), refreshed by a check
 * (`initialize` + `session/new`, no prompt) when the record is old or has none. Null when the agent has told nothing yet
 * and cannot be asked now (not installed, not signed in).
 */
export async function discoverSpecModels(spec: AcpAgentSpec, now: () => number = Date.now): Promise<DiscoveredModels | null> {
  const read = () => {
    const caps = readAcpCaps(spec.providerId)
    return caps && caps.models.length ? { caps, models: caps.models } : null
  }
  let found = read()
  const fresh = found && now() - found.caps.checkedAt < MODELS_FRESH_MS
  if (!fresh && specInstalled(spec) && now() - (discoveryAttempts.get(spec.id) ?? 0) > DISCOVERY_RETRY_MS) {
    discoveryAttempts.set(spec.id, now())
    let run = discoveryRuns.get(spec.id)
    if (!run) {
      run = checkSpecAgent(spec).catch(() => null).finally(() => discoveryRuns.delete(spec.id))
      discoveryRuns.set(spec.id, run)
    }
    await run
    found = read()
  }
  if (!found) return null
  return {
    models: found.models.map((m) => ({ id: m.id, name: m.name || m.id, ...(m.reasoning ?? found!.caps.reasoning ? { reasoning: (m.reasoning ?? found!.caps.reasoning)! } : {}) })),
    defaultModelId: found.caps.defaultModelId,
    stale: !fresh,
  }
}

export { installRecipeFor }
