/**
 * The server's agent-process janitor: the supervisor (supervisor.ts) wired to the profile database, the run registry and
 * the preview runner, with its timers. One instance per server process; the settings live in the profile's key/value
 * store (`agentProcesses.settings`), shown in Settings → Агенты.
 */
import { homedir } from "node:os"
import { getSqlite } from "../db"
import { getJson, setJson } from "../db/kv"
import { getRunRegistry } from "../runs/registry"
import { getPreviewRunner } from "../preview-runner"
import { terminalManager } from "../terminal/manager"
import {
  AgentProcessSupervisor,
  createDefaultSupervisorDeps,
  DEFAULT_AGENT_PROCESS_SETTINGS,
  type AgentProcessGroup,
  type AgentProcessSettings,
  type ChatActivity,
  type EvictionEvent,
  type OwnerMap,
  type SupervisorDeps,
} from "./supervisor"
import type { PidBudget } from "./proc"

const SETTINGS_KEY = "agentProcesses.settings"
export const IDLE_MINUTES_OPTIONS = [0, 10, 30, 60, 120, 240, 720] as const
export const CAP_OPTIONS = [1, 2, 3, 4, 6, 8, 12] as const
const SWEEP_MS = 60_000
const WATCHDOG_MS = 30_000
const ACTIVITY_TTL_MS = 3_000
const LIST_TTL_MS = 4_000
const OPEN_TASK_STATUSES = "'queued','running','needs_input','stalled'"

export function readAgentProcessSettings(): AgentProcessSettings {
  let stored: Partial<AgentProcessSettings> | null = null
  try {
    stored = getJson<Partial<AgentProcessSettings>>(SETTINGS_KEY)
  } catch {
    /* no profile database open (a test, early boot): defaults */
  }
  const idle = stored?.idleMinutes
  const cap = stored?.capPerProject
  return {
    idleMinutes: typeof idle === "number" && (IDLE_MINUTES_OPTIONS as readonly number[]).includes(idle) ? idle : DEFAULT_AGENT_PROCESS_SETTINGS.idleMinutes,
    capPerProject: typeof cap === "number" && Number.isInteger(cap) && cap >= 1 && cap <= 50 ? cap : DEFAULT_AGENT_PROCESS_SETTINGS.capPerProject,
    cleanShortLived: typeof stored?.cleanShortLived === "boolean" ? stored.cleanShortLived : DEFAULT_AGENT_PROCESS_SETTINGS.cleanShortLived,
  }
}

export function writeAgentProcessSettings(patch: Partial<AgentProcessSettings>): AgentProcessSettings {
  const next = { ...readAgentProcessSettings(), ...patch }
  setJson(SETTINGS_KEY, next)
  return readAgentProcessSettings()
}

interface ActivityRow {
  chatId: string
  projectId: string
  lastAt: number
  taskOpen: number
}

let activityCache: { at: number; byChat: Map<string, ActivityRow & { active: boolean }> } | null = null

function loadActivity(now: number): Map<string, ActivityRow & { active: boolean }> {
  if (activityCache && now - activityCache.at < ACTIVITY_TTL_MS) return activityCache.byChat
  const rows = getSqlite()
    .prepare(
      `SELECT c.id AS chatId, c.project_id AS projectId,
        MAX(COALESCE(c.updated_at, c.created_at, 0) * 1000,
            COALESCE((SELECT MAX(s.updated_at) FROM sub_chats s WHERE s.chat_id = c.id), 0) * 1000,
            COALESCE((SELECT MAX(r.updated_at) FROM runs r WHERE r.chat_id = c.id), 0)) AS lastAt,
        (SELECT COUNT(*) FROM project_tasks t WHERE t.task_chat_id = c.id AND t.status IN (${OPEN_TASK_STATUSES})) AS taskOpen
       FROM chats c WHERE c.deleted_at IS NULL`,
    )
    .all() as ActivityRow[]
  const running = new Set<string>()
  try {
    for (const run of getRunRegistry().listActive()) running.add(run.chatId)
  } catch {
    /* registry not up: treat as no runs, the DB rows still say what is open */
  }
  const byChat = new Map(rows.map((row) => [row.chatId, { ...row, active: running.has(row.chatId) || row.taskOpen > 0 }]))
  activityCache = { at: now, byChat }
  return byChat
}

function defaultOwners(): OwnerMap {
  const sqlite = getSqlite()
  const chats = sqlite
    .prepare("SELECT id, project_id AS projectId, worktree_path AS worktreePath, archived_at AS archivedAt, deleted_at AS deletedAt FROM chats WHERE worktree_path IS NOT NULL AND branch IS NOT NULL")
    .all() as Array<{ id: string; projectId: string; worktreePath: string; archivedAt: number | null; deletedAt: number | null }>
  const projects = sqlite.prepare("SELECT id, path FROM projects WHERE path IS NOT NULL").all() as Array<{ id: string; path: string }>
  return {
    chats: chats.map((chat) => ({ id: chat.id, projectId: chat.projectId, worktreePath: chat.worktreePath, archived: chat.archivedAt != null || chat.deletedAt != null })),
    projects,
    agentRoots: [`${homedir()}/.gora`],
  }
}

export function defaultActivity(chatId: string, now = Date.now()): ChatActivity {
  const row = loadActivity(now).get(chatId)
  return row ? { active: row.active, lastActivityAt: row.lastAt } : { active: false, lastActivityAt: 0 }
}

export function defaultProjectActivity(projectId: string, now = Date.now()): ChatActivity {
  let active = false
  let last = 0
  for (const row of loadActivity(now).values()) {
    if (row.projectId !== projectId) continue
    active ||= row.active
    last = Math.max(last, row.lastAt)
  }
  return { active, lastActivityAt: last }
}

let supervisor: AgentProcessSupervisor | null = null
let lastBudget: PidBudget | null = null

export function getAgentProcessSupervisor(overrides: Partial<SupervisorDeps> = {}): AgentProcessSupervisor {
  if (!supervisor) {
    supervisor = new AgentProcessSupervisor(
      createDefaultSupervisorDeps({
        owners: defaultOwners,
        activity: (chatId) => defaultActivity(chatId),
        projectActivity: (projectId) => defaultProjectActivity(projectId),
        settings: readAgentProcessSettings,
        terminalPids: () => {
          try {
            return terminalManager.alivePids()
          } catch {
            return new Set()
          }
        },
        previews: () => {
          try {
            return getPreviewRunner().list()
          } catch {
            return []
          }
        },
        evictPreview: async (key) => {
          try {
            return await getPreviewRunner().evict(key)
          } catch {
            return false
          }
        },
        managedPids: () => {
          try {
            return getPreviewRunner().rootPids()
          } catch {
            return new Set()
          }
        },
        ...overrides,
      }),
    )
  }
  return supervisor
}

export function resetAgentProcessSupervisorForTests(): void {
  supervisor = null
  activityCache = null
  lastBudget = null
}

/** A fresh listing (the panel, the agent tool); also refreshes the cached one the status bar reads. */
export function listAgentProcesses(maxAgeMs = LIST_TTL_MS): AgentProcessGroup[] {
  const janitor = getAgentProcessSupervisor()
  const last = janitor.lastScan()
  // Several open panels poll this; a scan reads the whole process table, so a pass from the last seconds is reused.
  if (last.at > 0 && Date.now() - last.at < maxAgeMs) return last.groups
  return janitor.scan()
}

export interface AgentProcessesStatus {
  /** The container's pid budget (cgroup), null where there is no cgroup file. */
  pids: PidBudget | null
  /** What the janitor saw at its last pass. */
  agent: { groups: number; devServers: number; threads: number; at: number }
  /** The newest eviction (the owner is told about it in the status bar for a day). */
  lastEviction: EvictionEvent | null
}

/** Cheap: the cgroup read plus the numbers of the last pass; never scans the process table. */
export function agentProcessesStatus(now = Date.now()): AgentProcessesStatus {
  let pids: PidBudget | null = lastBudget
  try {
    pids = getAgentProcessSupervisor().budgetNow()
    lastBudget = pids
  } catch {
    /* keep the last reading */
  }
  const last = supervisor?.recentEvictions()[0] ?? null
  const lastScan = supervisor?.lastScan() ?? { at: 0, groups: [] as AgentProcessGroup[] }
  return {
    pids,
    agent: {
      groups: lastScan.groups.length,
      devServers: lastScan.groups.filter((group) => group.kind === "dev-server").length,
      threads: lastScan.groups.reduce((sum, group) => sum + group.threads, 0),
      at: lastScan.at,
    },
    lastEviction: last && now - last.at < 24 * 3_600_000 ? last : null,
  }
}

/** A chat closed (archived, deleted, its task done or cancelled): stop what it left running. Fire and forget; never throws. */
export function stopAgentProcessesOfChat(chatId: string | null | undefined, reason: "chat-closed" | "archived" = "chat-closed", options: { now?: boolean } = {}): void {
  if (!chatId) return
  const run = (ids: string[]) => {
    try {
      void getAgentProcessSupervisor().stopForChats(ids, reason).catch((error) => console.warn("[agent-processes] stop for chat failed:", error))
    } catch (error) {
      console.warn("[agent-processes] stop for chat failed:", error)
    }
  }
  // Before the chat's row goes (a delete) the scan must happen now; otherwise closures that come in a burst (twenty tasks
  // finishing together) share one scan a moment later.
  if (options.now) return run([chatId])
  closedChats.add(chatId)
  if (closedTimer) return
  closedTimer = setTimeout(() => {
    const ids = [...closedChats]
    closedChats.clear()
    closedTimer = null
    run(ids)
  }, CLOSE_DEBOUNCE_MS)
  closedTimer.unref?.()
}
const CLOSE_DEBOUNCE_MS = 2_000
const closedChats = new Set<string>()
let closedTimer: ReturnType<typeof setTimeout> | null = null

/** Start the janitor (the headless server calls this once); returns the stop function. Linux procfs only. */
export function startAgentProcessJanitor(): () => void {
  const janitor = getAgentProcessSupervisor()
  const guarded = (job: () => Promise<unknown>) => {
    let busy = false
    return async () => {
    if (busy) return
    busy = true
    try {
      await job()
    } catch (error) {
      console.warn("[agent-processes] pass failed:", error)
    } finally {
      busy = false
    }
    }
  }
  const sweep = setInterval(guarded(() => janitor.sweep()), SWEEP_MS)
  const watchdog = setInterval(guarded(() => janitor.watchdog()), WATCHDOG_MS)
  sweep.unref?.()
  watchdog.unref?.()
  return () => {
    clearInterval(sweep)
    clearInterval(watchdog)
  }
}
