/**
 * Proves a downloaded Claude Code binary before it is switched on: it answers
 * `--version` with the expected number and the SDK gets its model list from it
 * (a control request: no prompt, no tokens, no account needed). Nothing else of
 * an unverified binary is ever run.
 */
import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { claudeModelList, type ClaudeCodeModel } from "../../../shared/claude-code"
import { ClaudeCodeError } from "./cli-dist"
import { getClaudeQuery } from "./launch"
import { createClaudeModelSession } from "./models"

export interface ClaudeCodeProbe {
  version: string
  models: ClaudeCodeModel[]
}

const VERSION_TIMEOUT_MS = 15_000
const MODELS_TIMEOUT_MS = 25_000

function cliVersion(binary: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binary, ["--version"], { timeout: VERSION_TIMEOUT_MS, env: { ...process.env, DISABLE_AUTOUPDATER: "1" } }, (error, stdout) => {
      if (error) return reject(error)
      resolve(stdout.trim().split(/\s+/)[0] ?? "")
    })
  })
}

/** `--version` (must equal `expectedVersion` when given) and `supportedModels()` through the SDK, each with a timeout. */
export async function probeClaudeBinary(binary: string, expectedVersion?: string): Promise<ClaudeCodeProbe> {
  let version: string
  try {
    version = await cliVersion(binary)
  } catch (error) {
    throw new ClaudeCodeError("probe-failed", `--version: ${shortReason(error)}`)
  }
  if (expectedVersion && version !== expectedVersion) throw new ClaudeCodeError("probe-failed", `--version says ${version || "nothing"}`)
  const configDir = await mkdtemp(join(tmpdir(), "gora-claude-probe-"))
  let timer: ReturnType<typeof setTimeout> | undefined
  let release!: () => void
  const done = new Promise<void>((resolve) => { release = resolve })
  async function* prompt() { await done }
  try {
    const query = await getClaudeQuery()
    const session = createClaudeModelSession(query as never, {
      prompt: prompt(),
      options: {
        cwd: configDir,
        env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: "1" },
        pathToClaudeCodeExecutable: binary,
        tools: [],
        mcpServers: {},
        strictMcpConfig: true,
        settingSources: [],
        persistSession: false,
      },
    })
    try {
      const rows = await Promise.race([
        session.supportedModels(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), MODELS_TIMEOUT_MS) }),
      ])
      const models = claudeModelList(rows)
      if (!models.length) throw new Error("empty model list")
      return { version, models }
    } finally {
      release()
      await session.close()
    }
  } catch (error) {
    throw error instanceof ClaudeCodeError ? error : new ClaudeCodeError("probe-failed", `models: ${shortReason(error)}`)
  } finally {
    if (timer) clearTimeout(timer)
    await rm(configDir, { recursive: true, force: true })
  }
}

/** The first line of an error, without paths. */
function shortReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return (text.split("\n")[0] ?? "").replace(/\/[^\s:]+/g, "…").slice(0, 120)
}
