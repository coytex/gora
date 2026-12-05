import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { getClaudeShellEnvironment } from "./claude/env"
import { probeAcpAgent, type AcpProbeResult } from "./provider-connect/acp-probe"
import { isDemoMode } from "./demo"

export interface CursorRuntimeProbe {
  installed: boolean
  authenticated: boolean
  models: Array<{ modelId: string; name: string }>
  detail: string | null
}

const CACHE_TTL_MS = 60_000
const PROBE_TIMEOUT_MS = 20_000
const probeCache = new Map<
  string,
  { expiresAt: number; value: CursorRuntimeProbe }
>()
// In-flight probes per key fingerprint: concurrent callers share one spawn.
const probeInFlight = new Map<string, Promise<CursorRuntimeProbe>>()

function cursorEnvironment(): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const source of [process.env, getClaudeShellEnvironment()]) {
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === "string") merged[key] = value
    }
  }
  return merged
}

export function findCursorAgentBinary(
  environment: Record<string, string> = cursorEnvironment(),
): string | null {
  const pathValue =
    environment.PATH || environment.Path || process.env.PATH || ""
  const isWindows = process.platform === "win32"
  const names = isWindows
    ? ["cursor-agent.exe", "cursor-agent.cmd", "agent.exe", "agent.cmd"]
    : ["cursor-agent", "agent"]
  const directories = [
    ...pathValue.split(delimiter),
    join(homedir(), ".local", "bin"),
  ]
  for (const directory of directories) {
    if (!directory) continue
    for (const name of names) {
      const candidate = join(directory, name)
      try {
        if (existsSync(candidate)) return candidate
      } catch {
        // Ignore unreadable PATH entries.
      }
    }
  }
  return null
}

function redactCredential(message: string, credential: string): string {
  return credential ? message.split(credential).join("[redacted]") : message
}

/**
 * Validate through the same Cursor ACP initialize/session-new boundary used by
 * chat execution (the shared ACP probe). Binary presence alone is never
 * treated as authentication.
 */
export function cursorProbeFromAcp(result: AcpProbeResult, apiKey: string): CursorRuntimeProbe {
  if (!result.ok) {
    const error = result.error ?? ""
    const spawnFailed = /ENOENT|EACCES|spawn/i.test(error) && !/exited with code/i.test(error)
    return {
      installed: !spawnFailed,
      authenticated: false,
      models: [],
      detail: redactCredential(error || "Cursor rejected the credential.", apiKey),
    }
  }
  if (result.authenticated !== true) {
    return {
      installed: true,
      authenticated: false,
      models: [],
      detail: redactCredential(result.error ?? "Cursor rejected the credential.", apiKey),
    }
  }
  return { installed: true, authenticated: true, models: result.models, detail: null }
}

export async function probeCursorRuntime(
  apiKey?: string | null,
  options?: { bypassCache?: boolean },
): Promise<CursorRuntimeProbe> {
  // Demo mode: no cursor-agent probe.
  if (isDemoMode()) return { installed: false, authenticated: false, models: [], detail: "Cursor CLI (cursor-agent) is not installed." }
  const environment = cursorEnvironment()
  const binary = findCursorAgentBinary(environment)
  if (!binary) {
    return {
      installed: false,
      authenticated: false,
      models: [],
      detail: "Cursor CLI (cursor-agent) is not installed.",
    }
  }
  const key = apiKey?.trim()
  if (!key) {
    return {
      installed: true,
      authenticated: false,
      models: [],
      detail: "No Cursor API key is stored in Gora Settings.",
    }
  }
  const fingerprint = createHash("sha256").update(key).digest("hex")
  const cached = probeCache.get(fingerprint)
  if (!options?.bypassCache && cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  const inFlight = probeInFlight.get(fingerprint)
  if (inFlight) return inFlight
  const pending = probeAcpAgent(
    { command: binary, args: ["acp"], env: { ...environment, CURSOR_API_KEY: key }, cwd: homedir() },
    { timeoutMs: PROBE_TIMEOUT_MS },
  ).then((result) => {
    const value = cursorProbeFromAcp(result, key)
    // Skip the write if the cache was cleared while this probe ran.
    if (probeInFlight.get(fingerprint) === pending) {
      probeCache.set(fingerprint, {
        expiresAt: Date.now() + CACHE_TTL_MS,
        value,
      })
    }
    return value
  })
  probeInFlight.set(fingerprint, pending)
  try {
    return await pending
  } finally {
    if (probeInFlight.get(fingerprint) === pending) {
      probeInFlight.delete(fingerprint)
    }
  }
}

export function clearCursorRuntimeProbeCache(): void {
  probeCache.clear()
  probeInFlight.clear()
}
