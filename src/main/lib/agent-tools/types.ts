/**
 * Default agent tools: programs Gora installs for its agents on its own.
 * An entry of the registry (registry.ts) is plain data; the installers
 * (server-target.ts, mac-target.ts) and the controller (controller.ts) read
 * it, so another tool is a new entry, not a new code path.
 */

/** Where a tool is installed: the headless server (agents run there) or the owner's Mac (agent commands run there). */
export type AgentToolTarget = "server" | "mac"

/** A file or a folder of the pinned checkout copied into an installed skill. */
export interface AgentToolCopyRule {
  /** Relative to the checkout (or to the skill folder). A folder is copied file by file. */
  from: string
  /** Relative to the installed skill folder. */
  to: string
  /** With a folder `from`: only regular files with this extension. */
  ext?: string
}

export interface AgentToolSkill {
  /** The folder name in the shared skills folder (`~/.agents/skills/<name>`). */
  name: string
  copy: readonly AgentToolCopyRule[]
}

export interface AgentToolSpec {
  id: string
  name: string
  /** English, for logs and agents. The settings card has its own text in the language packs. */
  description: string
  homepage: string
  python: { min: readonly [number, number] }
  /** Installed into the managed venv, every package pinned. `binaries` must exist in the venv afterwards. */
  pypi: { packages: readonly { name: string; version: string }[]; binaries: readonly string[] }
  /** Server only: the pinned checkout the skills are taken from. */
  git?: { repo: string; commit: string }
  skills?: readonly AgentToolSkill[]
  targets: readonly AgentToolTarget[]
  /** One line for the agents' guide. */
  guide: string
}

export type AgentToolErrorCode =
  | "root-refused"
  | "python-missing"
  | "python-old"
  | "venv-failed"
  | "pip-failed"
  | "git-failed"
  | "skills-failed"
  | "unavailable"
  | "failed"

/** An install failure with a code the settings card words in the owner's language. */
export class AgentToolError extends Error {
  constructor(readonly code: AgentToolErrorCode, readonly detail = "") {
    super(detail ? `${code}: ${detail}` : code)
    this.name = "AgentToolError"
  }
}

export type AgentToolState = "installed" | "installing" | "error" | "disabled" | "absent"

export interface AgentToolStatus {
  id: string
  target: AgentToolTarget
  state: AgentToolState
  /** The installed version (null when nothing usable is installed). */
  version: string | null
  /** The version this build pins. */
  pinnedVersion: string
  /** Installed, but not the pinned version: «Обновить» brings it to the pin. */
  outdated: boolean
  auto: boolean
  error: { code: AgentToolErrorCode; detail: string } | null
}

/** What a target reports about the disk. */
export interface AgentToolProbe {
  version: string | null
  /** Everything in place at the pinned versions. */
  current: boolean
}

export interface AgentToolAdapter {
  readonly target: AgentToolTarget
  probe(spec: AgentToolSpec): Promise<AgentToolProbe>
  /** Make the tool current. `force` reinstalls the packages even when the pinned version is there. Throws AgentToolError. */
  install(spec: AgentToolSpec, options: { force: boolean }): Promise<void>
  /** Delete only the managed paths. */
  remove(spec: AgentToolSpec): Promise<void>
}

export interface StoredToolState {
  auto?: boolean
  error?: { code: AgentToolErrorCode; detail: string; at: number } | null
}

export interface AgentToolsStore {
  read(id: string): Promise<StoredToolState>
  write(id: string, patch: StoredToolState): Promise<void>
}
