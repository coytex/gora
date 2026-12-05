/**
 * Where Gora keeps its MCP policy: `<data>/mcp-policy.json` (scope and auth
 * mode per server; no secrets) and `<data>/mcp-credentials.bin` (per-project
 * tokens and keys, encrypted by the runtime secret store exactly like
 * provider-credentials.bin). Shared credentials stay where they always were:
 * in the engine's own config (~/.claude.json `_oauth`/headers, Codex's store).
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { getRuntime } from "../../runtime"
import { asSafeStorageLike } from "../../runtime/secret-store"
import { SafeStorageDecryptError, SafeStorageJsonStore, type SafeStorageLike } from "../safe-storage"
import {
  emptyCredentialFile,
  emptyPolicyFile,
  type McpCredentialFile,
  type McpPolicyFile,
  type McpProjectCredential,
} from "./policy"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parsePolicyFile(raw: unknown): McpPolicyFile {
  const file = emptyPolicyFile()
  if (!isRecord(raw) || !isRecord(raw.servers)) return file
  for (const [key, value] of Object.entries(raw.servers)) {
    if (!isRecord(value)) continue
    const scope = value.scope === "projects" ? "projects" : "global"
    const auth = value.auth === "per-project" ? "per-project" : "shared"
    const projects = Array.isArray(value.projects) ? value.projects.filter((item): item is string => typeof item === "string") : []
    file.servers[key] = { scope, projects, auth }
  }
  return file
}

async function writeAtomic(filePath: string, data: string | Buffer, mode = 0o600): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const temporaryPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    await writeFile(temporaryPath, data, { mode })
    await rename(temporaryPath, filePath)
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export class McpPolicyStore {
  readonly #filePath: string
  #cache: { value: McpPolicyFile; mtimeMs: number } | null = null
  #queue: Promise<unknown> = Promise.resolve()

  constructor(filePath: string) {
    this.#filePath = filePath
  }

  async load(): Promise<McpPolicyFile> {
    const stats = await stat(this.#filePath).catch(() => null)
    if (!stats) return emptyPolicyFile()
    if (this.#cache && this.#cache.mtimeMs === stats.mtimeMs) return structuredClone(this.#cache.value)
    let value: McpPolicyFile
    try {
      value = parsePolicyFile(JSON.parse(await readFile(this.#filePath, "utf-8")))
    } catch {
      console.error("[mcp-policy] mcp-policy.json is unreadable; using the default scopes")
      return emptyPolicyFile()
    }
    this.#cache = { value, mtimeMs: stats.mtimeMs }
    return structuredClone(value)
  }

  update(mutate: (file: McpPolicyFile) => void): Promise<McpPolicyFile> {
    const run = this.#queue.then(async () => {
      const file = await this.load()
      mutate(file)
      await writeAtomic(this.#filePath, `${JSON.stringify(file, null, 2)}\n`)
      this.#cache = null
      return file
    })
    this.#queue = run.catch(() => undefined)
    return run
  }
}

const CREDENTIALS_CACHE_TTL_MS = 5_000

export class McpCredentialStore {
  readonly #store: SafeStorageJsonStore<McpCredentialFile>
  #cache: { value: McpCredentialFile; expiresAt: number } | null = null
  #unreadable = false
  #queue: Promise<unknown> = Promise.resolve()

  constructor(options: { filePath: string; safeStorage: SafeStorageLike }) {
    this.#store = new SafeStorageJsonStore<McpCredentialFile>(options)
  }

  async load(): Promise<McpCredentialFile> {
    if (this.#cache && this.#cache.expiresAt > Date.now()) return structuredClone(this.#cache.value)
    let stored: McpCredentialFile | null
    try {
      stored = await this.#store.load()
      this.#unreadable = false
    } catch (error) {
      if (error instanceof SafeStorageDecryptError) {
        this.#unreadable = true
        console.error("[mcp-policy] stored MCP credentials exist but could not be unlocked")
        return emptyCredentialFile()
      }
      throw error
    }
    const value: McpCredentialFile = isRecord(stored) && isRecord(stored.servers) ? { version: 1, servers: stored.servers } : emptyCredentialFile()
    this.#cache = { value, expiresAt: Date.now() + CREDENTIALS_CACHE_TTL_MS }
    return structuredClone(value)
  }

  update(mutate: (file: McpCredentialFile) => void): Promise<void> {
    const run = this.#queue.then(async () => {
      this.#cache = null
      const file = await this.load()
      // Never overwrite credentials this runtime cannot read with a near-empty file.
      if (this.#unreadable) throw new SafeStorageDecryptError("Stored MCP credentials could not be unlocked; refusing to overwrite them.")
      mutate(file)
      await this.#store.save(file)
      this.#cache = null
    })
    this.#queue = run.catch(() => undefined)
    return run
  }

  async get(key: string, projectPath: string): Promise<McpProjectCredential | undefined> {
    return (await this.load()).servers[key]?.[projectPath]
  }

  set(key: string, projectPath: string, patch: Partial<Omit<McpProjectCredential, "updatedAt">>): Promise<void> {
    return this.update((file) => {
      const byProject = (file.servers[key] ??= {})
      const next: McpProjectCredential = { ...(byProject[projectPath] ?? {}), ...patch, updatedAt: Date.now() }
      for (const field of ["oauth", "headers", "env"] as const) {
        const value = next[field]
        if (value === undefined || (field !== "oauth" && Object.keys(value as object).length === 0)) delete next[field]
      }
      byProject[projectPath] = next
    })
  }

  clear(key: string, projectPath: string): Promise<void> {
    return this.update((file) => {
      const byProject = file.servers[key]
      if (!byProject) return
      delete byProject[projectPath]
      if (Object.keys(byProject).length === 0) delete file.servers[key]
    })
  }
}

let policyStore: McpPolicyStore | null = null
let credentialStore: McpCredentialStore | null = null

export function getMcpPolicyStore(): McpPolicyStore {
  policyStore ??= new McpPolicyStore(join(getRuntime().host.paths.data, "mcp-policy.json"))
  return policyStore
}

export function getMcpCredentialStore(): McpCredentialStore {
  credentialStore ??= new McpCredentialStore({
    filePath: join(getRuntime().host.paths.data, "mcp-credentials.bin"),
    safeStorage: asSafeStorageLike(getRuntime().secrets),
  })
  return credentialStore
}

/** Tests: point both stores somewhere else (null restores the runtime defaults). */
export function setMcpPolicyStoresForTests(stores: { policy: McpPolicyStore; credentials: McpCredentialStore } | null): void {
  policyStore = stores?.policy ?? null
  credentialStore = stores?.credentials ?? null
}

/**
 * Both files for one launch. A store that cannot be read never blocks a run:
 * the defaults (today's scopes, shared auth) apply and the error is logged
 * without its content.
 */
export async function loadMcpPolicyState(): Promise<{ policies: McpPolicyFile; credentials: McpCredentialFile }> {
  let policies: McpPolicyFile
  try {
    policies = await getMcpPolicyStore().load()
  } catch {
    return { policies: emptyPolicyFile(), credentials: emptyCredentialFile() }
  }
  // Decrypt only when some server actually uses per-project credentials.
  if (!Object.values(policies.servers).some((policy) => policy.auth === "per-project")) {
    return { policies, credentials: emptyCredentialFile() }
  }
  try {
    return { policies, credentials: await getMcpCredentialStore().load() }
  } catch (error) {
    console.error("[mcp-policy] could not read MCP credentials:", error instanceof Error ? error.name : "error")
    return { policies, credentials: emptyCredentialFile() }
  }
}
