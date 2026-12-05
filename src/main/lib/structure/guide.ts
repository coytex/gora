/** The prompt section of the structure feature. Empty unless the project's toggle is on. */
import { eq } from "drizzle-orm"
import { isAbsolute, resolve, sep } from "node:path"
import { chats, getDatabase, projects } from "../db"
import type { KvSqlite } from "../db/kv"
import { buildDesignGuide, type CraftRole } from "../../../shared/design-craft"
import { isStructureEnabled } from "./kv-store"
import { resolveChatInfo } from "./tool-run"

// i18n-ignore: instructions for the model
const GUIDE = `# Backend blueprint (the structure tool)
The owner sees the project's endpoints, tables, services, queues and links in the Схема (Blueprint) tab. Use the \`structure\` tool; call it with action "get" first.
- Orchestrator: when new backend work starts, \`propose_plan\` the whole planned structure BEFORE any code (endpoints, tables, services, queues, and links: reads, writes, calls, publishes, consumes, references). Tell the owner in one sentence that the plan is ready and ask them to approve it in the tab. Do not start tasks for cards the owner has not approved; put card keys into each task objective. Change the plan with \`update_plan\`.
- Several backends or services: first list the units (name and folder) in \`units\`, then for each its endpoints, tables and queues (field \`unit\`), then the links between services.
- A node of kind service is only an OUTSIDE dependency: a third-party API or SDK (an exchange API, a mail provider, a maps API). The backend's own modules are not services: group their endpoints with \`resource\` named after the module. Separate own backends are units.
- Task agent: \`claim\` the keys you will build, write the code, call \`refresh\`, then \`release\`. Say in your report if the result differs from the plan.
- Code that already exists is not a plan. If \`refresh\` reads nothing (exact:false, no items), describe what is there with \`report_code_items\` (file and line evidence; shown as "likely"), not \`propose_plan\`.
- Only the owner approves a plan (planState approved = a target to build, proposed = draft). \`branches\` lists the checkouts (main, worktrees); get with filter.branch reads another one.
- After \`refresh\`, group endpoints into business processes with \`describe_process\` and add one plain sentence per step with \`describe_steps\` (\`get\` with include ["flow"] and flowKey lists step ids), in the owner's language. Extra steps need file and line. The owner sees these as "described by AI".
- Dozens of endpoints: group them by meaning with \`set_groups\` (5-15 groups: short name in the owner's language, one-line summary, members as card keys, patterns like "/api/notes/*" so later endpoints join; pages and static files get their own groups). Unmatched cards show as "other"; \`get_groups\` lists cards per group and what is left.`

export const STRUCTURE_GUIDE_MAX = 2400

/**
 * The design layer's role: an agent working in the project's own folder is the orchestrator, one in a working copy of its own
 * (a task's worktree) is an executor. The same rule for every transport, so the same role gets the same text.
 */
export const designRoleFor = (root: string, projectPath: string): CraftRole => (resolve(root) === resolve(projectPath) ? "orchestrator" : "executor")

/** The structure guide, plus the design guide (order and craft rules of the role) when a role is known. Stable text: no per-turn values. */
export function buildStructureGuide(projectId: string | null | undefined, sqlite?: KvSqlite, role?: CraftRole): string {
  if (!projectId) return ""
  try {
    return isStructureEnabled(projectId, sqlite) ? (role ? `${GUIDE}\n\n${buildDesignGuide(role)}` : GUIDE) : ""
  } catch {
    return ""
  }
}

export interface GuideDeps {
  projects?: () => { id: string; path: string }[]
  sqlite?: KvSqlite
}

/** The project whose path is the longest prefix of `cwd` (a project folder or a worktree below it). */
export async function buildStructureGuideForCwd(cwd: string | null | undefined, deps: GuideDeps = {}): Promise<string> {
  try {
    if (!cwd || !isAbsolute(cwd)) return ""
    const target = resolve(cwd)
    const list = deps.projects ? deps.projects() : getDatabase().select({ id: projects.id, path: projects.path }).from(projects).all()
    let best: { id: string; len: number; base: string } | null = null
    for (const p of list) {
      if (!p.path) continue
      const base = resolve(p.path)
      if ((target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)) && (!best || base.length > best.len)) best = { id: p.id, len: base.length, base }
    }
    return best ? buildStructureGuide(best.id, deps.sqlite, designRoleFor(target, best.base)) : ""
  } catch {
    return ""
  }
}

export function buildStructureGuideForChat(chatId: string, sqlite?: KvSqlite): string {
  try {
    const chat = getDatabase().select({ projectId: chats.projectId, kind: chats.kind }).from(chats).where(eq(chats.id, chatId)).get()
    if (!chat?.projectId || chat.kind === "hub") return ""
    const info = resolveChatInfo(chatId)
    return buildStructureGuide(chat.projectId, sqlite, info ? designRoleFor(info.root, info.projectPath) : undefined)
  } catch {
    return ""
  }
}
