/**
 * `agentProcesses.*`: the process panel's server half. `list` shows what agents left running (per project), `stop`
 * stops one group, `settings`/`setSettings` are the janitor's two knobs (Settings → Агенты). The sweep itself runs on
 * the server (service.ts); nothing here scans on a timer.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { getSqlite } from "../../db"
import { getPreviewRunner } from "../../preview-runner"
import { publicProcedure, router } from "../index"
import { CAP_OPTIONS, IDLE_MINUTES_OPTIONS, agentProcessesStatus, getAgentProcessSupervisor, listAgentProcesses, readAgentProcessSettings, writeAgentProcessSettings } from "../../agent-processes/service"

const owner = publicProcedure.use(({ ctx, next }) => {
  // Agent tokens manage their own project's processes through the agent_processes tool, not through the panel.
  if (ctx.identity?.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Owner only" })
  return next()
})

export const agentProcessesRouter = router({
  list: owner.input(z.object({ projectId: z.string().min(1).max(200).optional(), chatId: z.string().min(1).max(200).optional() }).strict().optional()).query(({ input }) => {
    // A chat names its project: the panel of a chat lists the processes of that chat's project.
    const projectId = input?.projectId ?? (input?.chatId ? ((getSqlite().prepare("SELECT project_id AS projectId FROM chats WHERE id = ?").get(input.chatId) as { projectId: string } | undefined)?.projectId ?? "") : undefined)
    // A preview the runner runs is listed as a preview (with its chat and whether someone looks at it), not as a bare process.
    const groups = listAgentProcesses().filter((group) => group.kind !== "engine" && !group.managed && (projectId === undefined || group.projectId === projectId))
    const previews = getAgentProcessSupervisor().previews().filter((preview) => projectId === undefined || preview.projectId === projectId)
    return {
      at: Date.now(),
      previews: previews.map((preview) => ({
        key: preview.key,
        chatId: preview.chatId,
        projectId: preview.projectId,
        name: preview.name,
        phase: preview.phase,
        port: preview.port,
        startedAt: preview.startedAt,
        idleMs: Math.max(0, Date.now() - preview.lastUsedAt),
        viewerActive: preview.viewerActive,
      })),
      processes: groups.map((group) => ({
        pgid: group.pgid,
        leaderPid: group.leaderPid,
        kind: group.kind,
        command: group.cmd,
        cwd: group.cwd,
        ports: group.ports,
        startedAt: group.startedAt,
        idleMs: group.idleMs > 1e12 ? null : group.idleMs,
        threads: group.threads,
        chatId: group.chatId,
        projectId: group.projectId,
        managed: group.managed,
        protectedBy: group.protectedBy,
      })),
      status: agentProcessesStatus(),
    }
  }),
  stop: owner.input(z.object({ pgid: z.number().int().positive() }).strict()).mutation(async ({ input }) => {
    const result = await getAgentProcessSupervisor().stopByPgid(input.pgid, "owner")
    return result
  }),
  /** Stop one preview of the list (the runner's own stop: the process group, the state file). */
  stopPreview: owner.input(z.object({ key: z.string().min(1).max(300) }).strict()).mutation(async ({ input }) => {
    const runner = getPreviewRunner()
    if (!runner.list().some((preview) => preview.key === input.key)) return { ok: false as const }
    await runner.stop(input.key)
    return { ok: true as const }
  }),
  settings: owner.query(() => ({ ...readAgentProcessSettings(), idleOptions: [...IDLE_MINUTES_OPTIONS], capOptions: [...CAP_OPTIONS] })),
  setSettings: owner
    .input(
      z
        .object({
          idleMinutes: z.number().refine((value) => (IDLE_MINUTES_OPTIONS as readonly number[]).includes(value)).optional(),
          capPerProject: z.number().int().min(1).max(50).optional(),
          cleanShortLived: z.boolean().optional(),
        })
        .strict(),
    )
    .mutation(({ input }) => writeAgentProcessSettings(input)),
})
