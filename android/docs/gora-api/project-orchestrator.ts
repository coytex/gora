import { observable } from "@trpc/server/observable"
import { and, eq, isNull } from "drizzle-orm"
import { z } from "zod"
import { chats, getDatabase, projects, projectTasks } from "../../db"
import { AGENT_PROVIDER_IDS } from "../../../../shared/provider-policy"
import {
  CHAT_KIND_PROJECT,
  ensureProjectChat,
  getProjectToolRole,
  getTaskByChat,
  listTasks,
  projectOrchestratorEvents,
  projectTaskRunner,
  setOrchestratorEngine,
  type ProjectOrchestratorEvent,
} from "../../project-orchestrator"
import { publicProcedure, router } from "../index"
import { internalServiceProjectIds } from "../../project-visibility"
import { getRuntime } from "../../../runtime"
import { RUN_STATUS_CHANGED_CHANNEL, type RunStatusChangedPayload } from "../../../../shared/run-status-events"
import { getTask, setTaskEngine, toTaskView } from "../../project-orchestrator/repository"
import { isProjectTaskProvider } from "../../project-orchestrator/types"
import { findTaskForRun, getTaskExecutionView, getTaskExecutionViews } from "../../project-orchestrator/execution-view"

const providerSchema = z.enum(AGENT_PROVIDER_IDS)
/** Built-in providers plus custom ACP agents (`acp:<id>`). */
const taskProviderSchema = z.string().refine(isProjectTaskProvider, "Unknown provider")

export const projectOrchestratorRouter = router({
  /** Projects with their project chat id and task counts (sidebar). */
  overview: publicProcedure.query(() => {
    const db = getDatabase()
    const rows = db.select().from(projects).all()
    const internal = internalServiceProjectIds(db, rows)
    const allProjects = rows.filter(project => !internal.has(project.id))
    const projectChats = db
      .select({ id: chats.id, projectId: chats.projectId, updatedAt: chats.updatedAt })
      .from(chats)
      .where(and(eq(chats.kind, CHAT_KIND_PROJECT), isNull(chats.archivedAt)))
      .all()
    const tasks = getTaskExecutionViews(db.select().from(projectTasks).all().map(row => toTaskView(row)))
      .map(({ projectId, taskChatId, status, provider, model, title, id, execution }) =>
        ({ projectId, taskChatId, status, provider, model, title, id, execution }))
    return allProjects.map((project) => ({
      id: project.id,
      name: project.name,
      path: project.path,
      projectChatId: projectChats.find((c) => c.projectId === project.id)?.id ?? null,
      tasks: tasks.filter((t) => t.projectId === project.id),
    }))
  }),

  /** Open (or create) the project chat; remembers the orchestrator's engine. */
  ensure: publicProcedure
    .input(
      z.object({
        projectId: z.string(),
        provider: providerSchema.optional(),
        model: z.string().optional().nullable(),
      }),
    )
    .mutation(({ input }) => {
      const { chat, subChat, created } = ensureProjectChat(
        input.projectId,
        input.provider ? { provider: input.provider, model: input.model ?? null } : undefined,
      )
      return { chatId: chat.id, subChatId: subChat.id, created }
    }),

  setEngine: publicProcedure
    .input(z.object({ chatId: z.string(), provider: providerSchema, model: z.string().optional().nullable() }))
    .mutation(({ input }) => {
      setOrchestratorEngine(input.chatId, { provider: input.provider, model: input.model ?? null })
      return { ok: true }
    }),

  tasks: publicProcedure
    .input(z.object({ chatId: z.string() }))
    .query(({ input }) => getTaskExecutionViews(listTasks(input.chatId, { limit: -1 }))),

  /** "orchestrator" for project chats, "task" for task chats, else null. */
  chatRole: publicProcedure
    .input(z.object({ chatId: z.string() }))
    .query(({ input }) => getProjectToolRole(input.chatId)),

  taskForChat: publicProcedure
    .input(z.object({ chatId: z.string() }))
    .query(({ input }) => {
      const task = getTaskByChat(input.chatId)
      return task ? getTaskExecutionView(task) : null
    }),

  /** Move a task chat to another engine; its next turn uses it. */
  setTaskEngine: publicProcedure
    .input(z.object({ taskId: z.string(), provider: taskProviderSchema, model: z.string().optional().nullable() }))
    .mutation(({ input }) => setTaskEngine(input.taskId, { provider: input.provider, model: input.model ?? null })),

  /** Follow-up into a task chat; `provider` (+ `model`) switches its engine first. */
  sendToTask: publicProcedure
    .input(z.object({
      taskId: z.string(),
      message: z.string().min(1).max(20_000),
      provider: taskProviderSchema.optional(),
      model: z.string().optional().nullable(),
      delivery: z.enum(["interrupt", "after_turn"]).optional(),
    }))
    .mutation(async ({ input }) => {
      if (input.provider) {
        // Refuse before switching: a busy task keeps its engine.
        const task = getTask(input.taskId)
        if (task && getTaskExecutionView(task).execution.activeRunIds.length > 0) {
          throw new Error("The task is still running; wait for its update or cancel it first")
        }
        await setTaskEngine(input.taskId, { provider: input.provider, model: input.model ?? null })
      }
      return projectTaskRunner.sendToTask(input.taskId, input.message, input.delivery ?? "interrupt")
    }),

  cancelTask: publicProcedure
    .input(z.object({ taskId: z.string() }))
    .mutation(({ input }) => projectTaskRunner.cancelTask(input.taskId)),

  /** Stop-all for a project chat: cancels every active task and auto-react. */
  cancelAll: publicProcedure
    .input(z.object({ chatId: z.string() }))
    .mutation(async ({ input }) => ({ cancelled: await projectTaskRunner.cancelProject(input.chatId) })),

  headlessRuns: publicProcedure.query(() => projectTaskRunner.activeHeadlessSubChats()),

  onEvent: publicProcedure.subscription(() =>
    observable<ProjectOrchestratorEvent>((emit) => {
      const listener = (event: ProjectOrchestratorEvent) => emit.next(event)
      projectOrchestratorEvents.on("event", listener)
      const unsubscribeRuns = getRuntime().events.subscribe(event => {
        if (event.channel !== RUN_STATUS_CHANGED_CHANNEL) return
        const payload = event.payload as RunStatusChangedPayload
        if (!payload || typeof payload.runId !== "string") return
        const task = findTaskForRun(payload.runId)
        if (task) emit.next({ type: "tasks-changed", taskId: task.id,
          projectId: task.projectId, orchestratorChatId: task.orchestratorChatId })
      })
      return () => {
        unsubscribeRuns()
        projectOrchestratorEvents.off("event", listener)
      }
    }),
  ),
})
