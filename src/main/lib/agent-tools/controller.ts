/**
 * Install, update, remove and status of the default agent tools for one
 * target. Idempotent and de-duplicated: a second request while one runs gets
 * the same run, and a tool that is already current is never touched. A failure
 * is logged (one line), stored, and never thrown at the caller of `ensureAll`.
 */
import { createLogger } from "../log"
import { AGENT_TOOLS, findAgentTool } from "./registry"
import { AgentToolError, type AgentToolAdapter, type AgentToolSpec, type AgentToolStatus, type AgentToolsStore } from "./types"

const log = createLogger("agent-tools")

/** After a failure, an opportunistic check does not try again for this long. */
export const RETRY_AFTER_MS = 10 * 60_000
/** After a success, an opportunistic check does not look at the disk again for this long. */
export const RECHECK_AFTER_MS = 10 * 60_000

export interface AgentToolsController {
  readonly target: AgentToolAdapter["target"]
  list(): readonly AgentToolSpec[]
  status(id: string): Promise<AgentToolStatus>
  statusAll(): Promise<AgentToolStatus[]>
  /**
   * Install what is missing or outdated. Without `manual`, only when the owner's switch is on.
   * `opportunistic` (an event that fires often) also skips tools checked or failed a moment ago.
   */
  ensure(id: string, options?: { manual?: boolean; force?: boolean; opportunistic?: boolean }): Promise<AgentToolStatus>
  /** `ensure` for every tool of this target: the background start-up and pairing step. Never throws. */
  ensureAll(options?: { opportunistic?: boolean }): Promise<void>
  setAuto(id: string, auto: boolean): Promise<AgentToolStatus>
  /** Reinstall at the pinned versions. */
  update(id: string): Promise<AgentToolStatus>
  /** Delete the managed files and switch automatic install off for this tool. */
  remove(id: string): Promise<AgentToolStatus>
}

export function createAgentToolsController(deps: {
  adapter: AgentToolAdapter
  store: AgentToolsStore
  tools?: readonly AgentToolSpec[]
  now?: () => number
}): AgentToolsController {
  const { adapter, store } = deps
  const now = deps.now ?? Date.now
  const tools = (deps.tools ?? AGENT_TOOLS).filter((tool) => tool.targets.includes(adapter.target))
  const running = new Map<string, Promise<void>>()
  const checkedAt = new Map<string, number>()
  const label = (spec: AgentToolSpec) => `${spec.name} (${adapter.target})`

  const spec = (id: string): AgentToolSpec => {
    const found = tools.find((tool) => tool.id === id) ?? (findAgentTool(id)?.targets.includes(adapter.target) ? findAgentTool(id) : undefined)
    if (!found) throw new AgentToolError("unavailable", `unknown tool ${id}`)
    return found
  }

  async function status(id: string): Promise<AgentToolStatus> {
    const tool = spec(id)
    const stored = await store.read(id)
    const auto = stored.auto !== false
    const pinnedVersion = tool.pypi.packages[0]!.version
    const base = { id, target: adapter.target, pinnedVersion, auto } as const
    if (running.has(id)) return { ...base, state: "installing", version: null, outdated: false, error: null }
    const probe = await adapter.probe(tool).catch(() => ({ version: null, current: false }))
    if (probe.version && probe.current) return { ...base, state: "installed", version: probe.version, outdated: false, error: null }
    if (stored.error) {
      return { ...base, state: "error", version: probe.version, outdated: probe.version !== null, error: { code: stored.error.code, detail: stored.error.detail } }
    }
    if (probe.version) return { ...base, state: "installed", version: probe.version, outdated: true, error: null }
    return { ...base, state: auto ? "absent" : "disabled", version: null, outdated: false, error: null }
  }

  function start(id: string, force: boolean): Promise<void> {
    const existing = running.get(id)
    if (existing) return existing
    const tool = spec(id)
    const run = (async () => {
      try {
        const probe = await adapter.probe(tool).catch(() => ({ version: null, current: false }))
        if (probe.current && !force) {
          await store.write(id, { error: null })
          log.info(`${label(tool)}: up to date (${probe.version})`)
        } else {
          await adapter.install(tool, { force })
          const after = await adapter.probe(tool)
          if (!after.current) throw new AgentToolError("failed", "the installed files do not match the pinned versions")
          await store.write(id, { error: null })
          log.info(`${label(tool)}: installed ${after.version}`)
        }
      } catch (error) {
        const failure = error instanceof AgentToolError ? error : new AgentToolError("failed", error instanceof Error ? error.message : String(error))
        log.warn(`${label(tool)}: ${failure.message}`)
        await store.write(id, { error: { code: failure.code, detail: failure.detail, at: now() } }).catch(() => undefined)
      } finally {
        checkedAt.set(id, now())
        running.delete(id)
      }
    })()
    running.set(id, run)
    return run
  }

  async function ensure(id: string, options: { manual?: boolean; force?: boolean; opportunistic?: boolean } = {}): Promise<AgentToolStatus> {
    const stored = await store.read(id)
    if (stored.auto === false && !options.manual) return status(id)
    if (options.opportunistic && !running.has(id)) {
      const last = checkedAt.get(id)
      const window = stored.error ? RETRY_AFTER_MS : RECHECK_AFTER_MS
      if (last !== undefined && now() - last < window) return status(id)
      if (stored.error && now() - stored.error.at < RETRY_AFTER_MS) return status(id)
    }
    await start(id, options.force === true)
    return status(id)
  }

  /** Starts the run and answers with the status at once ("installing"); the settings card polls. */
  async function kick(id: string, force: boolean): Promise<AgentToolStatus> {
    void start(id, force)
    return status(id)
  }

  return {
    target: adapter.target,
    list: () => tools,
    status,
    statusAll: () => Promise.all(tools.map((tool) => status(tool.id))),
    ensure,
    async ensureAll(options) {
      for (const tool of tools) {
        try {
          await ensure(tool.id, { opportunistic: options?.opportunistic })
        } catch (error) {
          log.warn(`${label(tool)}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    },
    async setAuto(id, auto) {
      spec(id)
      await store.write(id, { auto })
      return auto ? kick(id, false) : status(id)
    },
    async update(id) {
      spec(id)
      await store.write(id, { error: null })
      return kick(id, true)
    },
    async remove(id) {
      const tool = spec(id)
      await running.get(id)
      await store.write(id, { auto: false, error: null })
      try {
        await adapter.remove(tool)
        log.info(`${label(tool)}: removed`)
      } catch (error) {
        const failure = error instanceof Error ? error.message : String(error)
        log.warn(`${label(tool)}: remove failed: ${failure}`)
        await store.write(id, { error: { code: "failed", detail: failure, at: now() } })
      }
      checkedAt.delete(id)
      return status(id)
    },
  }
}
