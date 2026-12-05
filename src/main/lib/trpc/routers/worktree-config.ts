import { z } from "zod"
import { router, publicProcedure } from "../index"
import { getDatabase, projects } from "../../db"
import { eq } from "drizzle-orm"
import { isAbsolute, join } from "node:path"
import { TRPCError } from "@trpc/server"
import { assertDevicePath } from "../../device-file-scope"
import {
  detectWorktreeConfig,
  saveWorktreeConfig,
  getAvailableConfigPaths,
  type WorktreeConfig,
} from "../../git/worktree-config"

/** Where `saveWorktreeConfig` writes for `target` (keep in step with git/worktree-config.ts). */
function worktreeConfigTargetPath(projectPath: string, target: string): string {
  if (target === "cursor") return join(projectPath, ".cursor", "worktrees.json")
  if (target === "sphere") return join(projectPath, ".sphere", "worktree.json")
  return isAbsolute(target) ? target : join(projectPath, target)
}

const WorktreeConfigSchema = z.object({
  "setup-worktree-unix": z.union([z.array(z.string()), z.string()]).optional(),
  "setup-worktree-windows": z.union([z.array(z.string()), z.string()]).optional(),
  "setup-worktree": z.union([z.array(z.string()), z.string()]).optional(),
})

export const worktreeConfigRouter = router({
  /**
   * Get worktree config for a project
   * Detects from .cursor/worktrees.json or .sphere/worktree.json
   */
  get: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ ctx, input }) => {
      const db = getDatabase()
      const project = db
        .select()
        .from(projects)
        .where(eq(projects.id, input.projectId))
        .get()

      if (!project) {
        throw new Error("Project not found")
      }
      // A restricted device reads a project's setup only inside its scope (no-op for everyone else).
      assertDevicePath(ctx, project.path)

      const detected = await detectWorktreeConfig(project.path)
      const available = await getAvailableConfigPaths(project.path)

      return {
        config: detected.config,
        path: detected.path,
        source: detected.source,
        available,
        projectPath: project.path,
      }
    }),

  /**
   * Save worktree config for a project
   */
  save: publicProcedure
    .input(
      z.object({
        projectId: z.string(),
        config: WorktreeConfigSchema,
        target: z.enum(["cursor", "sphere"]).or(z.string()).default("sphere"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // A relative target stays inside the project.
      if (!isAbsolute(input.target) && input.target.split(/[\\/]/).includes("..")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid target path" })
      }
      const db = getDatabase()
      const project = db
        .select()
        .from(projects)
        .where(eq(projects.id, input.projectId))
        .get()

      if (!project) {
        throw new Error("Project not found")
      }
      assertDevicePath(ctx, worktreeConfigTargetPath(project.path, input.target), { write: true })

      const result = await saveWorktreeConfig(
        project.path,
        input.config as WorktreeConfig,
        input.target,
      )

      return result
    }),

  /**
   * Get available config paths for a project
   */
  getAvailablePaths: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ ctx, input }) => {
      const db = getDatabase()
      const project = db
        .select()
        .from(projects)
        .where(eq(projects.id, input.projectId))
        .get()

      if (!project) {
        throw new Error("Project not found")
      }
      assertDevicePath(ctx, project.path)

      return getAvailableConfigPaths(project.path)
    }),
})
