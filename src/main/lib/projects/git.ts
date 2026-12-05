/**
 * git for project creation, always as argv (spawn/execFile, shell: false):
 *
 *   git -c protocol.allow=never -c protocol.https.allow=always -c protocol.ssh.allow=always
 *       clone --progress -- <url> <dest>
 *   git -c init.defaultBranch=main init -q <dest>
 *   git -C <dest> -c user.name=Gora -c user.email=gora@localhost … add -A / commit -m "Новый проект"
 *
 * Clones never prompt (GIT_TERMINAL_PROMPT=0, ssh BatchMode), use whatever
 * credentials the runtime user already has (~/.gitconfig, credential helper,
 * ssh keys), are killed after a timeout, and their failures come back as
 * plain Russian text. `--` keeps a URL from ever being read as an option.
 */
import { execFile, spawn } from "node:child_process"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { ProjectCreateError } from "./errors"
import { tm } from "../i18n"

const execFileAsync = promisify(execFile)

export const DEFAULT_CLONE_TIMEOUT_MS = 15 * 60 * 1000

export interface CloneProgress {
  /** Russian stage label. */
  message: string
  percent: number | null
}

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20",
    LC_ALL: "C",
  }
}

/** Stage patterns with the language-pack key of each stage text. */
const STAGES: Array<[RegExp, string]> = [
  [/Counting objects/i, "srvFiles.git.counting"],
  [/Compressing objects/i, "srvFiles.git.compressing"],
  [/Receiving objects/i, "srvFiles.git.receiving"],
  [/Resolving deltas/i, "srvFiles.git.resolving"],
  [/Updating files|Checking out files/i, "srvFiles.git.checkout"],
]

/** Map one line of `git clone --progress` stderr to a stage. */
export function parseCloneProgress(line: string): CloneProgress | null {
  for (const [pattern, message] of STAGES) {
    if (pattern.test(line)) {
      const percent = /(\d{1,3})%/.exec(line)
      return { message: tm(message), percent: percent ? Math.min(100, Number(percent[1])) : null }
    }
  }
  return null
}

/** Russian explanation of a failed clone (stderr of git, plus the host for context). */
export function explainCloneFailure(stderr: string, host: string): string {
  const text = stderr.toLowerCase()
  if (/repository .* not found|not found|could not be found|does not exist|404/.test(text) && !/could not resolve host/.test(text)) {
    return tm("srvFiles.git.notFound", { host })
  }
  if (/could not read username|terminal prompts disabled|authentication failed|invalid username or password|403|401/.test(text)) {
    return tm("srvFiles.git.loginRequired", { host })
  }
  if (/permission denied \(publickey|permission denied, please try again|publickey/.test(text)) {
    return tm("srvFiles.git.sshKeyRejected", { host })
  }
  if (/host key verification failed|remote host identification has changed/.test(text)) {
    return tm("srvFiles.git.hostKey", { host })
  }
  if (/could not resolve host|name or service not known|temporary failure in name resolution/.test(text)) {
    return tm("srvFiles.git.hostNotFound", { host })
  }
  if (/connection timed out|operation timed out|failed to connect|connection refused|network is unreachable/.test(text)) {
    return tm("srvFiles.git.noConnection", { host })
  }
  if (/ssl|certificate/.test(text)) return tm("srvFiles.git.certificate", { host })
  if (/no space left/.test(text)) return tm("srvFiles.git.noSpace")
  if (/early eof|unexpected disconnect|rpc failed|the remote end hung up/.test(text)) return tm("srvFiles.git.disconnected", { host })
  if (/not a git repository|does not appear to be a git repository/.test(text)) return tm("srvFiles.git.notRepository")
  return tm("srvFiles.git.cloneFailed", { host })
}

/** Clone `url` into `dest` (missing or empty directory). */
export function cloneRepository(
  url: string,
  dest: string,
  options: { host: string; timeoutMs?: number; onProgress?: (progress: CloneProgress) => void; signal?: AbortSignal; gitBinary?: string },
): Promise<void> {
  const args = [
    "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "protocol.ssh.allow=always",
    "-c", "core.askPass=",
    "clone", "--progress", "--", url, dest,
  ]
  return new Promise<void>((resolve, reject) => {
    const child = spawn(options.gitBinary ?? "git", args, { shell: false, env: gitEnv(), stdio: ["ignore", "ignore", "pipe"] })
    let stderr = ""
    let buffered = ""
    let timedOut = false
    let settled = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, options.timeoutMs ?? DEFAULT_CLONE_TIMEOUT_MS)
    const onAbort = () => child.kill("SIGKILL")
    options.signal?.addEventListener("abort", onAbort, { once: true })
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener("abort", onAbort)
      if (error) reject(error)
      else resolve()
    }
    child.stderr!.setEncoding("utf8")
    child.stderr!.on("data", (chunk: string) => {
      if (stderr.length < 64 * 1024) stderr += chunk
      buffered += chunk
      const lines = buffered.split(/[\r\n]/)
      buffered = lines.pop() ?? ""
      for (const line of lines) {
        const progress = parseCloneProgress(line)
        if (progress) options.onProgress?.(progress)
      }
    })
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish(new ProjectCreateError("PRECONDITION_FAILED", error.code === "ENOENT" ? tm("srvFiles.git.gitMissing") : tm("srvFiles.git.gitStartFailed")))
    })
    child.on("close", (code) => {
      if (code === 0) return finish()
      if (options.signal?.aborted) return finish(new ProjectCreateError("BAD_REQUEST", tm("srvFiles.git.cancelled")))
      if (timedOut) {
        const minutes = Math.round((options.timeoutMs ?? DEFAULT_CLONE_TIMEOUT_MS) / 60_000)
        return finish(new ProjectCreateError("TIMEOUT", tm("srvFiles.git.timeout", { minutes: String(minutes) })))
      }
      if (stderr.trim()) console.warn(`[projects] git clone from ${options.host} failed: ${stderr.trim().split("\n").slice(-3).join(" | ")}`)
      finish(new ProjectCreateError("BAD_REQUEST", explainCloneFailure(stderr, options.host)))
    })
  })
}

/** Identity and switches for Gora's own first commit: works without user.name/email on the server, no signing, no hooks. */
const FIRST_COMMIT_CONFIG = [
  "-c", "user.name=Gora", "-c", "user.email=gora@localhost",
  "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
]

/**
 * `git init` with branch main and a first commit of what is in `dest`
 * (README), so worktrees for tasks can branch from main right away. False
 * when git is missing or the commit fails — then `dest` is left as a plain
 * folder without `.git` (an unborn HEAD would break every task's worktree);
 * the project is still created.
 */
export async function initRepository(dest: string, gitBinary = "git"): Promise<boolean> {
  const git = (args: string[]) => execFileAsync(gitBinary, args, { env: gitEnv(), timeout: 30_000 })
  try {
    await git(["-c", "init.defaultBranch=main", "init", "-q", "--", dest])
  } catch {
    return false
  }
  try {
    await git(["-C", dest, ...FIRST_COMMIT_CONFIG, "add", "-A"])
    await git(["-C", dest, ...FIRST_COMMIT_CONFIG, "commit", "-q", "--no-verify", "--allow-empty", "-m", "Новый проект" /* i18n-ignore: first commit message, stored in the repository */])
    return true
  } catch (error) {
    console.warn("[projects] first commit of a new project failed, leaving it without git:", (error as Error)?.message)
    await rm(join(dest, ".git"), { recursive: true, force: true }).catch(() => {})
    return false
  }
}
