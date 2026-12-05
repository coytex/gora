/**
 * Where the managed tools live, and how they reach an agent's PATH.
 *
 * Server: `~/.gora-tools` in the home of the process that runs the agents.
 * Mac:    `~/Library/Application Support/Gora/agent-tools`.
 * Everything an installer or the remover touches is inside these roots.
 */
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"

export interface ToolPaths {
  root: string
  venv: string
  /** The venv's bin folder: the tool's commands, and every CLI `cli-hub install` adds. */
  bin: string
}

function pathsAt(root: string): ToolPaths {
  const venv = join(root, "venv")
  return { root, venv, bin: join(venv, "bin") }
}

export function serverToolPaths(home: string = homedir()): ToolPaths {
  return pathsAt(join(home, ".gora-tools"))
}

export function macToolPaths(home: string = homedir()): ToolPaths {
  return pathsAt(join(home, "Library", "Application Support", "Gora", "agent-tools"))
}

/** `~/.gora-tools/<tool>/<commit>`: the pinned checkout of a tool. */
export function checkoutDir(paths: ToolPaths, toolId: string, commit: string): string {
  return join(paths.root, toolId, commit)
}

/** Managed bin folders that exist on this machine. The venv's `python` is in them: they go at the END of a PATH, never in front of the system python. */
export function agentToolsBinDirs(home: string = homedir(), exists: (path: string) => boolean = existsSync): string[] {
  const candidates = [serverToolPaths(home).bin, join(serverToolPaths(home).root, "gora-bin"), ...(process.platform === "darwin" ? [macToolPaths(home).bin] : [])]
  return candidates.filter((dir) => exists(dir))
}

/** `pathValue` with the managed bin folders appended (once each). */
export function appendToolDirs(pathValue: string | undefined, dirs: readonly string[]): string {
  const parts = (pathValue ?? "").split(delimiter).filter(Boolean)
  for (const dir of dirs) if (!parts.includes(dir)) parts.push(dir)
  return parts.join(delimiter)
}

/**
 * The environment of an agent process with the managed tools on its PATH.
 * Returns the same object shape; a machine without the tools gets its env back unchanged.
 */
export function withAgentToolsPath<T extends Record<string, string | undefined>>(env: T, home?: string): T {
  const dirs = agentToolsBinDirs(home)
  if (dirs.length === 0) return env
  return { ...env, PATH: appendToolDirs(env.PATH, dirs) }
}
