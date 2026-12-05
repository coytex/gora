/**
 * Path checks for Claude Code config files a device names (commands, skills,
 * agents). Project files follow the role's file scope (`assertDevicePath`).
 * The user-level folders (`~/.claude/commands`, `~/.claude/skills`,
 * `~/.claude/agents`, plugin folders) lie outside every scope, yet the
 * pickers list their entries to every device: a restricted device may read a
 * markdown file inside them, and may change one only when its role grants
 * `settings` in full. A no-op for the owner, the local window and internal
 * callers.
 */
import { extname, isAbsolute, relative, sep } from "node:path"
import { permissionsOf } from "../../shared/device-roles"
import { assertDevicePath, deviceScopeOf, resolveForScope } from "./device-file-scope"

type ScopeContext = Parameters<typeof assertDevicePath>[0]

function strictlyInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export function assertDeviceConfigPath(
  ctx: ScopeContext,
  path: string,
  options: { userDirs: readonly string[]; access: "read" | "write" },
): void {
  if (!deviceScopeOf(ctx)) return
  try {
    // A write inside a project's agent/tool config (`.claude`, `.mcp.json`, …) needs `settings` in full too.
    assertDevicePath(ctx, path, { write: options.access === "write" })
  } catch (error) {
    const resolved = resolveForScope(path)
    const role = ctx.deviceRoleValue ?? { preset: "custom" as const }
    const settings = (ctx.devicePermissions ?? permissionsOf(role)).areas.settings
    const allowed =
      options.access === "read" ? extname(path).toLowerCase() === ".md" : settings === "full"
    if (resolved && allowed) {
      for (const dir of options.userDirs) {
        const root = resolveForScope(dir)
        if (root && strictlyInside(root, resolved)) return
      }
    }
    throw error
  }
}
