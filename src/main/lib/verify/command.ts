/**
 * Reading a shell command the way the ledger needs it: the `cd X &&` prefix becomes the working folder, leading
 * `KEY=value` assignments and `export KEY=value &&` become env entries (their VALUES are only ever hashed), and what
 * is left is the normalized command. Ports, paths and passwords that agents write into these prefixes never reach the ledger.
 */
import { createHash } from "node:crypto"
import { isAbsolute, relative, resolve } from "node:path"

export interface ParsedCommand {
  /** The command without the cd and env prefixes, whitespace collapsed. */
  command: string
  /** Working folder from a leading `cd`, relative to the root when inside it (posix), else absolute. */
  cwd: string | null
  /** Env assignments of the prefix. Values stay in memory: hash them, never store them. */
  env: Record<string, string>
  /** The env assignments as `export K=v; ` text, exactly as typed (so `$PATH` still expands): put it in front of `command` to run it. */
  envPrefix: string
}

const IGNORED_ENV = new Set(["HOME", "PWD", "TMPDIR", "OLDPWD", "SHLVL", "_"])

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) return value.slice(1, -1)
  return value
}

/** Take one shell word (quoted or bare) from the start of text. */
function word(text: string): { word: string; rest: string } | null {
  const match = /^(?:"(?:[^"\\]|\\.)*"|'[^']*'|(?:[^\s"'&;|]|\\.)+)+/.exec(text)
  return match ? { word: match[0], rest: text.slice(match[0].length) } : null
}

export function parseCommand(input: string, root?: string): ParsedCommand {
  let text = input.trim().replace(/\s+/g, " ")
  let cwd: string | null = null
  const env: Record<string, string> = {}
  let envPrefix = ""
  for (let guard = 0; guard < 40 && text; guard += 1) {
    let m = /^cd\s+/.exec(text)
    if (m) {
      const w = word(text.slice(m[0].length))
      const after = w && /^\s*(?:&&|;)\s*/.exec(w.rest)
      if (w && after) {
        const dir = unquote(w.word)
        const abs = isAbsolute(dir) ? dir : root ? resolve(root, dir) : dir
        const rel = root ? relative(root, abs) : abs
        cwd = root ? (rel.startsWith("..") ? abs : rel || ".") : dir
        text = w.rest.slice(after[0].length).trim()
        continue
      }
      break
    }
    m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(text)
    if (m) {
      const w = word(text.slice(m[0].length)) ?? { word: "", rest: text.slice(m[0].length) }
      const value = unquote(w.word)
      if (!IGNORED_ENV.has(m[1]!)) { env[m[1]!] = value; envPrefix += `export ${m[1]!}=${w.word}; ` }
      const after = /^\s*(?:&&|;)\s*/.exec(w.rest)
      text = (after ? w.rest.slice(after[0].length) : w.rest).trim()
      continue
    }
    break
  }
  return { command: text, cwd: cwd === "" ? null : cwd, env, envPrefix }
}

export const sha = (text: string, length = 0): string => {
  const hex = createHash("sha256").update(text).digest("hex")
  return length ? hex.slice(0, length) : hex
}

/** Hash of the env values for the given names; unset and empty are told apart. Values are not recoverable from it. */
export function hashEnv(names: readonly string[], source: Record<string, string | undefined>): { hash: string; names: string[] } {
  const sorted = [...new Set(names)].sort()
  return { hash: sha(sorted.map((name) => `${name}=${source[name] === undefined ? "\u0000unset" : sha(source[name]!)}`).join("\n"), 16), names: sorted }
}

/** Default toolchain probes for the tools the command uses. */
export function defaultToolchain(command: string): string[] {
  const probes: string[] = []
  if (/\b(node|npm|npx|pnpm|yarn|tsc|vitest|jest|playwright|next|vite|tsx)\b/.test(command)) probes.push("node -v")
  if (/\b(python3?|pytest|pip3?|uv|poetry|ruff|mypy)\b/.test(command)) probes.push("python3 -V")
  if (/\b(docker|docker-compose)\b/.test(command)) probes.push("docker --version")
  for (const tool of ["tsc", "playwright", "next", "vitest", "jest", "vite"]) if (new RegExp(`\\b${tool}\\b`).test(command)) probes.push(`${tool} --version`)
  return probes
}

export function isDockerCommand(command: string): boolean {
  return /\b(docker|docker-compose|psql|pg_dump|redis-cli|mysql)\b/.test(command)
}

/** Toolchain probes run without a shell and only from this list: a checks.yaml cannot make the server run anything else. */
const PROBE_TOOLS = new Set(["node", "npm", "npx", "pnpm", "yarn", "bun", "deno", "python", "python3", "pip", "pip3", "uv", "poetry", "ruff", "mypy", "pytest", "tsc", "vitest", "jest", "vite", "next", "playwright", "go", "cargo", "rustc", "java", "ruby", "php", "docker", "docker-compose", "make"])
export function parseProbe(probe: string): { bin: string; args: string[] } | null {
  const m = /^([a-z0-9_.-]+) (-v|-V|--version|version)$/.exec(probe.trim())
  return m && PROBE_TOOLS.has(m[1]!) ? { bin: m[1]!, args: [m[2]!] } : null
}

/** Commands whose result depends on, or changes, something outside the repository: never served from the cache when run ad hoc. */
export function isExternalCommand(command: string): boolean {
  return /\b(docker|docker-compose|podman|psql|pg_dump|pg_restore|redis-cli|mysql|mongosh|kubectl|helm|terraform|ansible|systemctl|rsync|scp|ssh|curl|wget|migrate|deploy|publish)\b|\bgit\s+push\b|\bprisma\s+(migrate|db)\b/i.test(command)
}
