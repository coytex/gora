/**
 * The user's Claude Code home, `~/.claude`: skills, commands, agents, plugins,
 * settings and the credentials file live under it. Built here once so every
 * reader agrees on the directory (the launch helper's isolated
 * CLAUDE_CONFIG_DIR is a different, per-run directory).
 */
import { homedir } from "node:os"
import { join } from "node:path"

/** `~/.claude` */
export function claudeHomeDir(): string {
  return join(homedir(), ".claude")
}

/** A path under `~/.claude`, e.g. `claudeHomePath("skills")`. */
export function claudeHomePath(...parts: string[]): string {
  return join(claudeHomeDir(), ...parts)
}
