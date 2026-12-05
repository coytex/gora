/**
 * `agent_processes`: the agent's own view of what it left running in its project (dev servers, watchers, test runs),
 * and the way to stop one it no longer needs. Defined once (zod) and wrapped by the three engine paths in
 * subagents/managed-tools.ts. Model-facing text, English. The chat comes from the run, never from an argument.
 */
import { z } from "zod"
import { getSqlite } from "../db"
import { classifyCommand } from "./classify"
import { getAgentProcessSupervisor, listAgentProcesses } from "./service"
import type { AgentProcessGroup } from "./supervisor"

export const AGENT_PROCESSES_TOOL_NAME = "agent_processes"

export const agentProcessesToolDefinition = {
  description:
    "Processes started in THIS project (dev servers, watchers, test runs), with their port, folder, age, thread count and which chat started them. action list: what is running and how many dev servers the project may keep (a hint when it is full). action stop (needs pgid from list): stop one group of processes, e.g. a dev server you no longer need. Gora stops dev servers on its own after the chat has been quiet for a while and when the project has too many, so stop what you start once you are done and reuse a running server instead of starting another. A stack that must outlive the chat on purpose (a test environment other work depends on): create an empty file .gora/keep-running in the project folder and Gora leaves its processes alone.",
  schema: z.object({
    action: z.enum(["list", "stop"]),
    pgid: z.number().int().positive().optional().describe("stop only: the pgid of the group from list."),
  }).strict(),
}

function projectOfChat(chatId: string): string | null {
  const row = getSqlite().prepare("SELECT project_id AS projectId FROM chats WHERE id = ?").get(chatId) as { projectId: string } | undefined
  return row?.projectId ?? null
}

const minutes = (ms: number): number => Math.round(ms / 60_000)

function describe(group: AgentProcessGroup, ownChatId: string) {
  return {
    pgid: group.pgid,
    kind: group.kind,
    command: group.cmd.slice(0, 160),
    ...(group.ports.length ? { ports: group.ports } : {}),
    cwd: group.cwd,
    ageMinutes: minutes(Date.now() - group.startedAt),
    idleMinutes: group.idleMs > 1e12 ? null : minutes(group.idleMs),
    threads: group.threads,
    startedBy: group.chatId === ownChatId ? "this chat" : group.chatId ? "another chat of the project" : "unknown",
    ...(group.protectedBy ? { cannotStop: group.protectedBy === "active" ? "belongs to a chat with a running turn" : group.protectedBy === "kept" ? "marked .gora/keep-running" : group.protectedBy } : {}),
  }
}

export async function executeAgentProcessesTool(raw: unknown, context: { parent: { chatId: string } }): Promise<Record<string, unknown>> {
  const input = agentProcessesToolDefinition.schema.parse(raw)
  const chatId = context.parent.chatId
  const projectId = projectOfChat(chatId)
  if (!projectId) return { ok: false, error: "This chat has no project, so there is nothing to list." }
  const supervisor = getAgentProcessSupervisor()
  if (input.action === "list") {
    const groups = listAgentProcesses(0).filter((group) => group.projectId === projectId && group.kind !== "engine")
    const cap = supervisor.capStatus(projectId)
    return { ok: true, devServers: cap.count, devServerLimit: cap.cap, ...(cap.hint ? { hint: cap.hint } : {}), processes: groups.map((group) => describe(group, chatId)) }
  }
  if (!input.pgid) return { ok: false, error: "stop needs pgid (from action list)." }
  const group = listAgentProcesses(0).find((entry) => entry.pgid === input.pgid && entry.projectId === projectId)
  if (!group) return { ok: false, error: "No such process group in this project (it may have stopped already). Call list again." }
  if (group.protectedBy === "active" && group.chatId !== chatId) return { ok: false, error: "That group belongs to another chat that is working right now; ask the owner or leave it." }
  if (group.protectedBy === "kept") return { ok: false, error: "That group is marked .gora/keep-running; remove the marker first if it should go." }
  if (group.protectedBy === "terminal") return { ok: false, error: "That runs in a terminal the owner has open; leave it." }
  if (group.protectedBy === "service" || group.protectedBy === "managed") return { ok: false, error: group.protectedBy === "managed" ? "That is the Preview panel's server: use preview_server stop." : "That is a service (a database or proxy) somebody set up on purpose; Gora does not stop it from here." }
  const result = await supervisor.stopByPgid(group.pgid, "agent", { projectId })
  return result.ok ? { ok: true, stopped: group.pgid } : { ok: false, error: result.error ?? "not stopped" }
}

/**
 * Called before an agent's Bash command runs: a command that starts one more dev server in a project that already
 * has its limit is refused with a hint (the tool error the model reads). null = let it run. Never throws.
 */
const LAUNCHERS = new Set(["npm", "pnpm", "yarn", "bun", "bunx", "npx", "node", "nodejs", "deno", "python", "python3", "uvicorn", "gunicorn", "hypercorn", "flask", "streamlit", "php", "cargo", "rails", "hugo", "jekyll", "next", "nuxt", "nuxi", "vite", "webpack", "nodemon", "tsx", "ts-node-dev", "storybook", "expo", "astro", "live-server", "http-server", "browser-sync", "json-server", "ngrok", "cloudflared"])
const WRAPPERS = new Set(["nohup", "setsid", "exec", "env", "time", "sudo", "stdbuf", "command"])

/** Does this shell command LAUNCH a dev server (not merely mention one: grep, pkill, git commit -m ...)? Pure. */
export function startsDevServer(command: string, depth = 0): boolean {
  for (const raw of command.split(/[;&|\n]+/)) {
    let segment = raw.trim().replace(/^[({\s]+/, "")
    for (;;) {
      const next = segment.replace(/^([A-Za-z_][A-Za-z0-9_]*=\S*|timeout\s+\d+\w*)\s+/, "")
      if (next === segment) break
      segment = next
    }
    const words = segment.split(/\s+/)
    let at = 0
    while (words[at] && WRAPPERS.has(words[at]!.split("/").pop()!)) at += 1
    const first = (words[at] ?? "").split("/").pop() ?? ""
    if (/^(sh|bash|zsh|dash)$/.test(first) && depth < 3) {
      const inner = /\s-\w*c\s+(.*)$/s.exec(segment)?.[1]
      if (inner && startsDevServer(inner.replace(/^['"]|['"]$/g, ""), depth + 1)) return true
      continue
    }
    if (LAUNCHERS.has(first) && classifyCommand(words.slice(at).join(" ")) === "dev-server") return true
  }
  return false
}

export function devServerCapRefusal(subChatId: string, command: unknown): string | null {
  try {
    if (typeof command !== "string" || !startsDevServer(command)) return null
    const row = getSqlite().prepare("SELECT c.project_id AS projectId FROM sub_chats s JOIN chats c ON c.id = s.chat_id WHERE s.id = ?").get(subChatId) as { projectId: string } | undefined
    if (!row) return null
    const cap = getAgentProcessSupervisor().capStatus(row.projectId)
    return cap.full ? `${cap.hint} (agent_processes list shows them.)` : null
  } catch {
    return null
  }
}
