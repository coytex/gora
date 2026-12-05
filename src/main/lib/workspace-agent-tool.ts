import type { DocumentContext } from "../../shared/document-context"
import type { DeviceContext } from "../../shared/device-context"
import { createHash } from "node:crypto"
import { access, stat } from "node:fs/promises"
import { constants as fsConstants } from "node:fs"
import { and, desc, eq, isNull } from "drizzle-orm"
import { z } from "zod"
import { chats, getDatabase, projects } from "./db"
import { canSeeProject, filterByProject, internalServiceProjectIds, viewerForChat } from "./project-visibility"
import { resolveMainChatId as defaultResolveMainChatId } from "./project-orchestrator/repository"
import {
  createWorkspaceChat,
  WorkspaceCreationBlockedError,
} from "./workspace-creation"

export const WORKSPACE_TOOL_NAME = "workspaces"
export const WORKSPACE_TOOL_DESCRIPTION =
  "List registered projects and their chats, or start a new chat in a project. " +
  "Each chat is a real Gora chat listed under its project (a child of the project's main chat); " +
  "it does NOT spawn a subagent or child execution. Creating requires an explicit registered " +
  "projectId or exact projectPath. Report success only when status is 'created' or 'existing' and " +
  "verifiedVisible is true."

export const workspaceToolShape = {
  action: z
    .enum(["list", "create"])
    .describe("Use list to discover registered project choices; use create to start a chat in a project."),
  projectId: z
    .string()
    .optional()
    .describe("Exact id of an existing project returned by action=list."),
  projectPath: z
    .string()
    .optional()
    .describe("Exact folder path of an existing project returned by action=list."),
  name: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe("Chat display name. Required for action=create."),
  useWorktree: z
    .boolean()
    .optional()
    .describe("Create an isolated git worktree. Defaults to true."),
  idempotencyKey: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Stable key for this exact creation request. Reuse it on retries. If omitted, Gora derives one from project, name, and mode.",
    ),
}

export const workspaceToolInputSchema = z.object(workspaceToolShape)
export type WorkspaceToolInput = z.infer<typeof workspaceToolInputSchema>

export type WorkspaceAgentToolContext = {
  sourceChatId: string
  /** The sub-chat the turn runs in (the English lesson tool reads it). */
  subChatId?: string
  requestId?: string
  documentContext?: DocumentContext
  engine: "claude" | "codex" | "acp"
  /** Present on turns sent from a phone: enables device_action and location defaults. */
  deviceContext?: DeviceContext
  runId?: string
}

type WorkspaceToolDependencies = {
  database?: ReturnType<typeof getDatabase>
  createWorkspace?: typeof createWorkspaceChat
  resolveMainChatId?: (projectId: string) => string | null
}

type ProjectChoice = {
  id: string
  name: string
  path: string
  available: boolean
  blockedReason?: string
}

async function projectChoice(
  project: typeof projects.$inferSelect,
): Promise<ProjectChoice> {
  try {
    const info = await stat(project.path)
    if (!info.isDirectory()) {
      return {
        id: project.id,
        name: project.name,
        path: project.path,
        available: false,
        blockedReason: "path_not_directory",
      }
    }
    await access(project.path, fsConstants.R_OK | fsConstants.W_OK)
    return {
      id: project.id,
      name: project.name,
      path: project.path,
      available: true,
    }
  } catch {
    return {
      id: project.id,
      name: project.name,
      path: project.path,
      available: false,
      blockedReason: "path_missing_or_permission_denied",
    }
  }
}

function blocked(
  code: string,
  message: string,
  choices?: ProjectChoice[],
) {
  return {
    status: "blocked" as const,
    created: false,
    verifiedVisible: false,
    code,
    message,
    ...(choices ? { projects: choices } : {}),
  }
}

function deterministicWorkspaceId(
  context: WorkspaceAgentToolContext,
  key: string,
): string {
  return `gora_ws_${createHash("sha256")
    .update(`${context.sourceChatId}\0${key}`)
    .digest("hex")
    .slice(0, 24)}`
}

export async function runWorkspaceAgentTool(
  rawInput: WorkspaceToolInput,
  context: WorkspaceAgentToolContext,
  dependencies: WorkspaceToolDependencies = {},
) {
  const input = workspaceToolInputSchema.parse(rawInput)
  const db = dependencies.database ?? getDatabase()
  const createWorkspace = dependencies.createWorkspace ?? createWorkspaceChat
  const projectRows = db
    .select()
    .from(projects)
    .orderBy(projects.name)
    .all()
  const internal = internalServiceProjectIds(db, projectRows)
  // Private projects stay out of every other agent's list (a private project's agent sees itself + its grants).
  const viewer = viewerForChat(context.sourceChatId, db)
  const registeredProjects = filterByProject(viewer, projectRows, project => project.id, db).filter(project => !internal.has(project.id))
  const choices = await Promise.all(registeredProjects.map(projectChoice))

  if (input.action === "list") {
    const workspaces = db
      .select({
        id: chats.id,
        name: chats.name,
        projectId: chats.projectId,
        path: chats.worktreePath,
        projectPath: projects.path,
        updatedAt: chats.updatedAt,
      })
      .from(chats)
      .innerJoin(projects, eq(chats.projectId, projects.id))
      .where(
        and(
          eq(chats.kind, "workspace"),
          isNull(chats.archivedAt),
        ),
      )
      .orderBy(desc(chats.updatedAt))
      .all()
      .filter((workspace) => canSeeProject(viewer, workspace.projectId, db))
      .map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        projectId: workspace.projectId,
        path: workspace.path || workspace.projectPath,
      }))
    return {
      status: "ok" as const,
      projects: choices,
      workspaces,
    }
  }

  const name = input.name?.trim()
  if (!name) {
    return blocked(
      "name_required",
      "Choose a chat name before creating it.",
    )
  }
  if (!input.projectId && !input.projectPath) {
    return blocked(
      "project_required",
      "Choose one registered projectId or exact projectPath from action=list.",
      choices,
    )
  }

  const byId = input.projectId
    ? registeredProjects.find((project) => project.id === input.projectId)
    : undefined
  const byPath = input.projectPath
    ? registeredProjects.find((project) => project.path === input.projectPath)
    : undefined
  if (input.projectId && !byId) {
    return blocked(
      "project_not_found",
      "The selected projectId is not registered in Gora. Run action=list and choose again.",
      choices,
    )
  }
  if (input.projectPath && !byPath) {
    return blocked(
      "project_not_found",
      "The selected projectPath is not registered in Gora. Run action=list and choose again.",
      choices,
    )
  }
  if (byId && byPath && byId.id !== byPath.id) {
    return blocked(
      "project_mismatch",
      "projectId and projectPath refer to different registered projects.",
      choices,
    )
  }

  const project = byId ?? byPath
  if (!project) {
    return blocked(
      "project_required",
      "Choose one registered projectId or exact projectPath from action=list.",
      choices,
    )
  }
  const availability = choices.find((choice) => choice.id === project.id)
  if (!availability?.available) {
    return blocked(
      "project_path_unavailable",
      "The selected registered project folder is missing or Gora lacks read/write permission.",
      choices,
    )
  }

  const useWorktree = input.useWorktree ?? true
  const key =
    input.idempotencyKey?.trim() ||
    `${project.id}\0${name.toLocaleLowerCase()}\0${useWorktree ? "worktree" : "local"}`
  const workspaceId = deterministicWorkspaceId(context, key)

  try {
    const workspace = await createWorkspace(
      {
        projectId: project.id,
        name,
        useWorktree,
        mode: "agent",
        parentChatId: (dependencies.resolveMainChatId ?? defaultResolveMainChatId)(project.id),
      },
      {
        actor: "agent",
        sourceChatId: context.sourceChatId,
        engine: context.engine,
        workspaceId,
      },
    )
    return {
      status: workspace.created ? ("created" as const) : ("existing" as const),
      created: workspace.created,
      verifiedVisible: workspace.verifiedVisible,
      workspace: {
        id: workspace.id,
        name: workspace.name,
        projectId: workspace.projectId,
        path: workspace.worktreePath,
      },
    }
  } catch (error) {
    if (error instanceof WorkspaceCreationBlockedError) {
      return blocked(error.code, error.message, choices)
    }
    return {
      status: "error" as const,
      created: false,
      verifiedVisible: false,
      code: "workspace_creation_failed",
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

export function toWorkspaceToolContent(result: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(result, null, 2),
      },
    ],
    ...((result as { status?: string }).status === "error"
      ? { isError: true as const }
      : {}),
  }
}
