/**
 * The process's preview runner (src/main/lib/preview-runner/runner.ts): the
 * `preview.*` procedures, the server's preview proxy and the project delete share
 * one instance. Projects come from the profile database; the port rule and the
 * AI helper's engine from the preview registry and the owner's model settings.
 */
import { redactPreviewLine, secretsEnvForProject } from "../secrets/preview-env"
import { eq } from "drizzle-orm"
import { realpathSync } from "node:fs"
import { join } from "node:path"
import { getRuntime } from "../../runtime"
import { getDatabase, projects } from "../db"
import { getJson } from "../db/kv"
import { RESERVED_PREVIEW_PORTS } from "../preview/preview-ports"
import { resolvePreviewAgent } from "./agent-engines"
import { PreviewRunner, type PreviewRunnerDeps, type PreviewRunnerLimits } from "./runner"
import { chatIdOfRunnerKey, chatVersionTarget } from "../preview-version"
import { fileTrustStore, memoryTrustStore, type PreviewTrustStore } from "./trust-store"

export { PreviewCapError, PreviewProjectMissingError, PreviewRunner } from "./runner"
export type { PreviewInfo, PreviewRunnerLimits } from "./runner"

let instance: PreviewRunner | null = null

/** The «this project runs its own code» confirmations live in the data folder, never in the project. */
function defaultTrustStore() {
  try {
    return fileTrustStore(join(getRuntime().host.paths.data, "preview-trust.json"))
  } catch {
    return memoryTrustStore()
  }
}

/**
 * A chat's own copy runs under the key `chat:<chatId>` (preview-version): its folder is the copy, its name the
 * project's. Whoever trusted the project to run its own code trusted its copies too, so the key's trust is the project's.
 */
function resolveRunnerKey(key: string): { path: string; name: string } | null {
  const chatId = chatIdOfRunnerKey(key)
  if (!chatId) return null
  const target = chatVersionTarget(chatId)
  return target?.worktreePath ? { path: target.worktreePath, name: target.projectName } : null
}

function withChatTrust(store: PreviewTrustStore): PreviewTrustStore {
  const asProject = (key: string): { projectId: string; path: string } | null => {
    const chatId = chatIdOfRunnerKey(key)
    const target = chatId ? chatVersionTarget(chatId) : null
    if (!target) return null
    try {
      return { projectId: target.projectId, path: realpathSync(target.projectPath) }
    } catch {
      return { projectId: target.projectId, path: target.projectPath }
    }
  }
  return {
    has: (id, path) => {
      const project = chatIdOfRunnerKey(id) ? asProject(id) : null
      return chatIdOfRunnerKey(id) ? (project ? store.has(project.projectId, project.path) : false) : store.has(id, path)
    },
    add: (id, path) => {
      const project = chatIdOfRunnerKey(id) ? asProject(id) : null
      if (project) store.add(project.projectId, project.path)
      else if (!chatIdOfRunnerKey(id)) store.add(id, path)
    },
  }
}

/** The project whose secrets a runner key (a project id or `chat:<id>`) uses. */
function secretProjectIdOfRunnerKey(key: string): string | null {
  const chatId = chatIdOfRunnerKey(key)
  if (!chatId) return key
  try { return chatVersionTarget(chatId)?.projectId ?? null } catch { return null }
}

const LIMITS_KEY = "previewRunner.limits"

/**
 * The owner's limits: the profile's `previewRunner.limits` ({ idleMinutes, maxPerProject }), then the environment
 * (GORA_PREVIEW_IDLE_MINUTES, GORA_PREVIEW_MAX_PER_PROJECT); anything missing falls back to the runner's defaults.
 */
export function readPreviewRunnerLimits(): PreviewRunnerLimits {
  let stored: PreviewRunnerLimits | null = null
  try {
    stored = getJson<PreviewRunnerLimits>(LIMITS_KEY)
  } catch {
    /* no profile database open (a test, early boot) */
  }
  const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined)
  return {
    idleMinutes: num(stored?.idleMinutes) ?? num(Number(process.env.GORA_PREVIEW_IDLE_MINUTES)),
    maxPerProject: num(stored?.maxPerProject) ?? num(Number(process.env.GORA_PREVIEW_MAX_PER_PROJECT)),
  }
}

export function configurePreviewRunner(overrides: Partial<PreviewRunnerDeps> = {}): PreviewRunner {
  void instance?.dispose()
  instance = new PreviewRunner({
    resolveProject: (projectId) => {
      if (chatIdOfRunnerKey(projectId)) return resolveRunnerKey(projectId)
      const row = getDatabase().select({ path: projects.path, name: projects.name }).from(projects).where(eq(projects.id, projectId)).get()
      return row ? { path: row.path, name: row.name } : null
    },
    agent: resolvePreviewAgent,
    limits: readPreviewRunnerLimits,
    projectOf: secretProjectIdOfRunnerKey,
    isReserved: (port) => RESERVED_PREVIEW_PORTS.includes(port),
    trust: withChatTrust(defaultTrustStore()),
    secretsEnv: (key) => secretsEnvForProject(secretProjectIdOfRunnerKey(key)),
    redactLog: (key, line) => redactPreviewLine(secretProjectIdOfRunnerKey(key), line),
    ...overrides,
  })
  // A preview nobody looks at is stopped, in the desktop app as well as on the server.
  instance.startIdleWatch()
  return instance
}

export function getPreviewRunner(): PreviewRunner {
  return instance ?? configurePreviewRunner()
}

/** The app is quitting: stop every preview this process started (their process groups outlive it otherwise). */
export async function disposePreviewRunner(): Promise<void> {
  const current = instance
  instance = null
  await current?.dispose()
}

export function resetPreviewRunnerForTests(): void {
  void instance?.dispose()
  instance = null
}
