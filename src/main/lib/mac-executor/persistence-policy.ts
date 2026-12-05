import { posix } from "node:path"
import { RejectionCode } from "../../../shared/executor-protocol"

/** Must accompany broad-shell approval; this scanner is deliberately not a sandbox. */
export const PERSISTENCE_POLICY_NOTICE = "Persistence requests are blocked by a deny-list policy, not a technical guarantee. Broad terminal access is not a sandbox: scripts and programs can bypass this policy, detach, or change your Mac. Revocation stops tracked processes and does not undo changes or guarantee absence of persistence."

export type PersistenceRule =
  | "launch-service" | "launch-directory" | "cron" | "login-item"
  | "detached-job" | "scheduled-job" | "terminal-session" | "ssh-background" | "daemon-keepalive" | "inspection-limit"
/** The wire carries the rule name so the agent and the owner are told what was refused (plain words in the language packs). */
export const PERSISTENCE_RULES: readonly PersistenceRule[] = ["launch-service", "launch-directory", "cron", "login-item", "detached-job", "scheduled-job", "terminal-session", "ssh-background", "daemon-keepalive", "inspection-limit"]
export type PersistencePolicyResult =
  | { allowed: true }
  | { allowed: false; code: RejectionCode.PERSISTENCE_REJECTED; rule: PersistenceRule }

const reject = (rule: PersistenceRule): PersistencePolicyResult => ({ allowed: false, code: RejectionCode.PERSISTENCE_REJECTED, rule })
const program = (word: string): string => posix.basename(word).toLowerCase()
const separators = new Set([";", "|", "&", "\n", "(", ")"])
const wrappers = new Set(["env", "sudo", "command", "exec", "builtin", "eval", "xargs", "time"])
/** Programs that only print or search text. A word like `nohup` or `crontab` after one of them is data (`grep -r nohup .`,
 * `which crontab`), not a command to run, so it is not a persistence request. Programs that can run
 * another command are deliberately not here: find -exec, xargs, awk system(), sed e, git aliases, shells, interpreters, and also
 * rg/ag (`rg --pre CMD` runs CMD per file), man and less/more (pager options run a command). */
const TEXT_ONLY_PROGRAMS = new Set(["grep", "egrep", "fgrep", "which", "whereis", "type", "echo", "printf", "cat", "head", "tail", "wc", "ls", "stat", "file", "basename", "dirname"])
const MAX_POLICY_BYTES = 256 * 1024
const MAX_POLICY_WORDS = 4096

/**
 * Lexical inspection only, never evaluation. Dequote literal words and escapes
 * to catch ordinary shell spellings (laun'ch'ctl, n\\ohup). Arbitrary expansion,
 * interpreters, downloaded scripts and renamed binaries cannot be made safe by
 * a deny-list. Mentions of sensitive directories are conservatively rejected,
 * including reads, rather than pretending to infer arbitrary program semantics.
 */
function tokens(source: string): string[] {
  const words = source.replace(/\\\r?\n/g, "").match(/(?:\\[^\n]|'[^']*'|"(?:\\.|[^"\\])*"|[^\s;|&()'"\\])+|[;|&()\n]/g) ?? []
  return words.map(word => word.replace(/['"]/g, "").replace(/\\(.)/g, "$1"))
}

function inspect(words: readonly string[]): PersistencePolicyResult {
  if (words.length > MAX_POLICY_WORDS) return reject("inspection-limit")
  const lower = words.map(word => word.toLowerCase())
  if (lower.some(word => /(?:^|\/)launch(?:agents|daemons)(?:\/|$)/.test(word))) return reject("launch-directory")
  let commandStart = true
  // The program of the simple command being read: the first word that is not an assignment or a wrapper.
  let current = ""
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]
    if (separators.has(word)) { commandStart = true; current = ""; continue }
    const name = program(word)
    const atCommand = commandStart
    if (commandStart && (/^[a-z_][a-z0-9_]*=/i.test(word) || wrappers.has(name) || word.startsWith("-"))) continue
    commandStart = false
    if (atCommand) current = name
    const textOnly = !atCommand && TEXT_ONLY_PROGRAMS.has(current)
    if (!textOnly) {
      if (name === "crontab") return reject("cron")
      if (["nohup", "disown", "setsid"].includes(name)) return reject("detached-job")
      if (atCommand && ["at", "batch"].includes(name)) return reject("scheduled-job")
      if (name === "caffeinate") return reject("daemon-keepalive")
    }
    if (!["launchctl", "osascript", "defaults", "tmux", "screen", "ssh"].includes(name)) continue
    const rawRest: string[] = []
    for (let next = index + 1; next < words.length && !separators.has(words[next]); next += 1) rawRest.push(words[next])
    const rest = rawRest.map(arg => arg.toLowerCase())
    if (name === "launchctl" && rest.some(arg => ["load", "bootstrap", "enable", "submit", "kickstart"].includes(arg))) return reject("launch-service")
    if (name === "osascript" && /login\s+item/i.test(rest.join(" "))) return reject("login-item")
    if (name === "defaults" && rest.includes("write") && rest.some(arg => /^(?:com\.apple\.loginwindow|\/library\/preferences\/com\.apple\.loginwindow)(?:\.plist)?$/.test(arg))) return reject("login-item")
    if (name === "tmux") {
      const safeCommand = ["list-sessions", "ls", "list-windows", "list-panes", "show-options"].includes(rawRest[0])
      const versionOnly = rawRest.length === 1 && rawRest[0] === "-V"
      // A name or option value such as `-s list-sessions` is not a command.
      // tmux also accepts abbreviated commands after an escaped semicolon.
      // Reject command chaining conservatively instead of guessing aliases.
      const chained = words.slice(index + 1).some(arg => separators.has(arg))
      if ((!safeCommand && !versionOnly) || chained) return reject("terminal-session")
    }
    if (name === "screen") {
      const safeOptions = ["-ls", "-list", "-r", "-x", "-wipe", "--version"]
      if (!safeOptions.includes(rawRest[0]) || rawRest.some(arg => arg.startsWith("-") && !safeOptions.includes(arg))) return reject("terminal-session")
    }
    if (name === "ssh" && rawRest.some(arg => /^-[^-]*[fNR]/.test(arg) || /^(?:-o)?(?:controlpersist|forkafterauthentication)=?(?:yes|[1-9])/i.test(arg))) return reject("ssh-background")
  }
  return { allowed: true }
}

/** The caller supplies the resolved executable as well as checking original argv. */
export function inspectPersistenceArgv(argv: readonly string[]): PersistencePolicyResult {
  if (argv.reduce((bytes, argument) => bytes + Buffer.byteLength(argument), 0) > MAX_POLICY_BYTES) return reject("inspection-limit")
  // The script of `sh -c "<script>"` is inspected on its own below, as a command line of its own. Reading it as the arguments of
  // `sh` would judge `grep -r nohup .` by the program `sh`, which is not text-only.
  const scripts = new Map<number, string>()
  for (let index = 0; index < argv.length; index += 1) {
    if (!["sh", "bash", "zsh", "dash", "ksh", "fish"].includes(program(argv[index]))) continue
    for (let flag = index + 1; flag < argv.length && argv[flag].startsWith("-"); flag += 1) {
      if (/^-[^-]*c/.test(argv[flag]) && argv[flag + 1] !== undefined) { scripts.set(flag + 1, argv[flag + 1]); break }
    }
  }
  const result = inspect(argv.flatMap((argument, index) => scripts.has(index) ? [] : tokens(argument)))
  if (!result.allowed) return result
  for (const script of scripts.values()) {
    const inspected = inspect(tokens(script))
    if (!inspected.allowed) return inspected
  }
  return result
}

/** Check the complete buffered shell input, including a pending partial line. */
export function inspectPersistenceInput(input: string): PersistencePolicyResult {
  if (Buffer.byteLength(input) > MAX_POLICY_BYTES) return reject("inspection-limit")
  return inspect(tokens(input))
}
