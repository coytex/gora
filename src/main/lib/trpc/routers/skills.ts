import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as fs from "fs/promises"
import * as path from "path"
import * as os from "os"
import { discoverInstalledPlugins, getPluginComponentPaths } from "../../plugins"
import { isDirentDirectory } from "../../fs/dirent"
import { getEnabledPlugins } from "./claude-settings"
import { claudeHomePath } from "../../claude-home"
import { installSkillFromSource, readSkillFrontmatter } from "../../agent-skills/install-skill"
import { ensureSharedSkillsLayout } from "../../agent-skills/shared-skills"
import { assertDevicePath } from "../../device-file-scope"
import { assertDeviceConfigPath } from "../../device-config-scope"
import type { Context } from "../index"

type ScopeContext = Pick<Context, "identity" | "devicePermissions" | "deviceRoleValue">

/** Role file scope of a skill file or folder a device changes (user-level skills: device-config-scope.ts). */
function assertSkillWritePath(ctx: ScopeContext, absolutePath: string): void {
  assertDeviceConfigPath(ctx, absolutePath, { userDirs: [claudeHomePath("skills")], access: "write" })
}

export interface FileSkill {
  name: string
  description: string
  source: "user" | "project" | "plugin"
  pluginName?: string
  path: string
  content: string
}

/** A leading `---` YAML block, up to and including its closing `---` line. */
const FRONTMATTER_BLOCK = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/

/**
 * Parse SKILL.md frontmatter to extract name and description. Only a plain
 * `---` YAML block is read (readSkillFrontmatter), and the body is cut here
 * without gray-matter: it runs `---js` frontmatter with eval, and these files
 * come from installed links, cloned projects and plugins.
 */
function parseSkillMd(rawContent: string): { name?: string; description?: string; content: string } {
  const meta = readSkillFrontmatter(rawContent)
  if (!meta) return { content: rawContent.trim() }
  return { ...meta, content: rawContent.replace(FRONTMATTER_BLOCK, "").trim() }
}

/**
 * Scan a directory for SKILL.md files
 */
async function scanSkillsDirectory(
  dir: string,
  source: "user" | "project" | "plugin",
  basePath?: string, // For project skills, the cwd to make paths relative to
): Promise<FileSkill[]> {
  const skills: FileSkill[] = []

  try {
    // Check if directory exists
    try {
      await fs.access(dir)
    } catch {
      return skills
    }

    const entries = await fs.readdir(dir, { withFileTypes: true })

    for (const entry of entries) {
      // Check if entry is a directory (follows symlinks)
      const isDir = await isDirentDirectory(dir, entry)
      if (!isDir) continue

      // Validate entry name for security (prevent path traversal)
      if (entry.name.includes("..") || entry.name.includes("/") || entry.name.includes("\\")) {
        console.warn(`[skills] Skipping invalid directory name: ${entry.name}`)
        continue
      }

      const skillMdPath = path.join(dir, entry.name, "SKILL.md")

      try {
        await fs.access(skillMdPath)
        const content = await fs.readFile(skillMdPath, "utf-8")
        const parsed = parseSkillMd(content)

        // For project skills, show relative path; for user skills, show ~/.claude/... path
        let displayPath: string
        if (source === "project" && basePath) {
          displayPath = path.relative(basePath, skillMdPath)
        } else {
          // For user skills, show ~/.claude/skills/... format
          const homeDir = os.homedir()
          displayPath = skillMdPath.startsWith(homeDir)
            ? "~" + skillMdPath.slice(homeDir.length)
            : skillMdPath
        }

        skills.push({
          name: parsed.name || entry.name,
          description: parsed.description || "",
          source,
          path: displayPath,
          content: parsed.content,
        })
      } catch (err) {
        // Skill directory doesn't have SKILL.md or read failed - skip it
      }
    }
  } catch (err) {
    console.error(`[skills] Failed to scan directory ${dir}:`, err)
  }

  return skills
}

// Shared procedure for listing skills
const listSkillsProcedure = publicProcedure
  .input(
    z
      .object({
        cwd: z.string().optional(),
      })
      .optional(),
  )
  .query(async ({ ctx, input }) => {
    if (input?.cwd) assertDevicePath(ctx, input.cwd)
    const userSkillsDir = claudeHomePath("skills")
    const userSkillsPromise = scanSkillsDirectory(userSkillsDir, "user")

    let projectSkillsPromise = Promise.resolve<FileSkill[]>([])
    if (input?.cwd) {
      const projectSkillsDir = path.join(input.cwd, ".claude", "skills")
      projectSkillsPromise = scanSkillsDirectory(projectSkillsDir, "project", input.cwd)
    }

    // Discover plugin skills
    const [enabledPluginSources, installedPlugins] = await Promise.all([
      getEnabledPlugins(),
      discoverInstalledPlugins(),
    ])
    const enabledPlugins = installedPlugins.filter(
      (p) => enabledPluginSources.includes(p.source),
    )
    const pluginSkillsPromises = enabledPlugins.map(async (plugin) => {
      const paths = getPluginComponentPaths(plugin)
      try {
        const skills = await scanSkillsDirectory(paths.skills, "plugin")
        return skills.map((skill) => ({ ...skill, pluginName: plugin.source }))
      } catch {
        return []
      }
    })

    // Scan all directories in parallel
    const [userSkills, projectSkills, ...pluginSkillsArrays] =
      await Promise.all([
        userSkillsPromise,
        projectSkillsPromise,
        ...pluginSkillsPromises,
      ])
    const pluginSkills = pluginSkillsArrays.flat()

    return [...projectSkills, ...userSkills, ...pluginSkills]
  })

/**
 * Generate SKILL.md content from name, description, and body
 */
function generateSkillMd(skill: { name: string; description: string; content: string }): string {
  const frontmatter: string[] = []
  frontmatter.push(`name: ${skill.name}`)
  if (skill.description) {
    frontmatter.push(`description: ${skill.description}`)
  }
  return `---\n${frontmatter.join("\n")}\n---\n\n${skill.content}`
}

/**
 * Resolve the absolute filesystem path of a skill given its display path
 */
function resolveSkillPath(displayPath: string): string {
  if (displayPath.startsWith("~")) {
    return path.join(os.homedir(), displayPath.slice(1))
  }
  return displayPath
}

export const skillsRouter = router({
  /**
   * List all skills from filesystem
   * - User skills: ~/.claude/skills/
   * - Project skills: .claude/skills/ (relative to cwd)
   */
  list: listSkillsProcedure,

  /**
   * Alias for list - used by @ mention
   */
  listEnabled: listSkillsProcedure,

  /**
   * Create a new skill
   */
  create: publicProcedure
    .input(
      z.object({
        name: z.string(),
        description: z.string(),
        content: z.string(),
        source: z.enum(["user", "project"]),
        cwd: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const safeName = input.name.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "")
      if (!safeName) {
        throw new Error("Skill name must contain at least one alphanumeric character")
      }
      if (input.cwd) assertDevicePath(ctx, input.cwd)

      let targetDir: string
      if (input.source === "project") {
        if (!input.cwd) {
          throw new Error("Project path (cwd) required for project skills")
        }
        targetDir = path.join(input.cwd, ".claude", "skills")
      } else {
        targetDir = claudeHomePath("skills")
        assertSkillWritePath(ctx, path.join(targetDir, safeName, "SKILL.md"))
        // First, so that a missing ~/.claude/skills becomes the link to the shared folder rather than a real folder.
        await ensureSharedSkillsLayout()
      }

      const skillDir = path.join(targetDir, safeName)
      const skillMdPath = path.join(skillDir, "SKILL.md")
      assertSkillWritePath(ctx, skillMdPath)

      // Check if already exists
      try {
        await fs.access(skillMdPath)
        throw new Error(`Skill "${safeName}" already exists`)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw err
        }
      }

      // Create directory and write SKILL.md
      await fs.mkdir(skillDir, { recursive: true })

      const fileContent = generateSkillMd({
        name: safeName,
        description: input.description,
        content: input.content,
      })

      await fs.writeFile(skillMdPath, fileContent, "utf-8")
      // A real ~/.claude/skills folder gets the new skill linked into the shared one (never throws).
      if (input.source === "user") await ensureSharedSkillsLayout()

      return {
        name: safeName,
        path: skillMdPath,
        source: input.source,
      }
    }),

  /**
   * Install a skill from a GitHub link into ~/.claude/skills, which every agent reads.
   * Several skills and no name give "choose"; a skill of that name already installed
   * gives "exists" unless replace is set. Failures throw in Russian.
   */
  installFromUrl: publicProcedure
    .input(
      z.object({
        url: z.string(),
        name: z.string().optional(),
        replace: z.boolean().optional(),
      })
    )
    .mutation(({ input }) => installSkillFromSource(input)),

  /**
   * Update a skill's SKILL.md content
   */
  update: publicProcedure
    .input(
      z.object({
        path: z.string(),
        name: z.string(),
        description: z.string(),
        content: z.string(),
        cwd: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const absolutePath = input.cwd && !input.path.startsWith("~") && !input.path.startsWith("/")
        ? path.join(input.cwd, input.path)
        : resolveSkillPath(input.path)
      if (input.cwd) assertDevicePath(ctx, input.cwd)
      assertSkillWritePath(ctx, absolutePath)

      // Verify file exists before writing
      await fs.access(absolutePath)

      const fileContent = generateSkillMd({
        name: input.name,
        description: input.description,
        content: input.content,
      })

      await fs.writeFile(absolutePath, fileContent, "utf-8")

      return { success: true }
    }),

  /**
   * Delete a skill directory
   */
  delete: publicProcedure
    .input(
      z.object({
        path: z.string(),
        cwd: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.path.includes("..")) {
        throw new Error("Invalid path")
      }

      const absolutePath = input.cwd && !input.path.startsWith("~") && !input.path.startsWith("/")
        ? path.join(input.cwd, input.path)
        : resolveSkillPath(input.path)

      // Skills are directories containing SKILL.md — delete the parent directory
      const skillDir = path.dirname(absolutePath)
      if (input.cwd) assertDevicePath(ctx, input.cwd)
      assertSkillWritePath(ctx, absolutePath)
      assertSkillWritePath(ctx, skillDir)
      await fs.access(skillDir)
      await fs.rm(skillDir, { recursive: true })
      // Drops the shared folder's link to a skill removed from a real ~/.claude/skills (never throws).
      await ensureSharedSkillsLayout()

      return { success: true }
    }),
})
