/**
 * Agent tool `server` (design §3). The run* functions take
 * raw model input and return plain result records ({ ok:false, error } on
 * refusal); the MCP/ACP wrappers add transport shape. Never returns key material.
 */
import { substituteSecrets } from "../secrets/substitute"
import { tool as aiTool } from "ai"
import { existsSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative } from "node:path"
import { z } from "zod"
import { getRuntime } from "../../runtime"
import { chatRoots, safely, toMcpContent, type ProjectToolContext } from "../project-orchestrator/tools"
import { shQuote } from "./exec"
import { getServersBackend } from "./index"
import { projectIdForChat, attachedServersForChat, resolveAttachedForChat } from "./scope"
import {
  SERVER_REFUSALS,
  SERVERS_ACTIVITY_CHANNEL,
  type AttachedServerSummary,
  type ServerRecord,
  type ServersBackend,
} from "./types"

export const SERVER_TOOL_NAME = "server"

export const serverToolShape = {
  action: z.enum(["list", "exec", "read_file", "write_file", "upload", "download", "logs"]).describe("list: attached servers and status. exec: run a shell command. read_file/write_file: text or base64 file content. upload/download: copy between this chat's project folder and the server. logs: journalctl unit or tail a file."),
  server: z.string().max(100).optional().describe("Server id or name (required for everything except list)."),
  command: z.string().min(1).max(20_000).optional().describe("exec: shell command (bash -lc)."),
  cwd: z.string().max(4_096).optional().describe("exec: remote working directory."),
  env: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/), z.string().max(4_096)).optional(),
  stdin: z.string().max(1_000_000).optional(),
  timeoutSec: z.number().int().min(1).max(3_600).optional().describe("exec: default 120."),
  path: z.string().min(1).max(4_096).optional().describe("read_file/write_file/logs: absolute remote path."),
  content: z.string().max(5_000_000).optional().describe("write_file: file content."),
  encoding: z.enum(["utf8", "base64"]).optional().describe("read_file/write_file: default utf8."),
  mode: z.string().regex(/^[0-7]{3,4}$/).optional().describe("write_file: octal mode, default 0644."),
  append: z.boolean().optional(),
  localPath: z.string().max(4_096).optional().describe("upload/download: absolute path inside this chat's project folder."),
  remotePath: z.string().max(4_096).optional(),
  recursive: z.boolean().optional().describe("upload/download: directories."),
  unit: z.string().regex(/^[A-Za-z0-9@._:\\-]{1,128}$/).optional().describe("logs: systemd unit."),
  lines: z.number().int().min(1).max(5_000).optional().describe("logs: default 200."),
  since: z.string().max(64).optional().describe("logs: journalctl --since value, e.g. \"-1h\"."),
}
const serverInputSchema = z.object(serverToolShape)
export type ServerToolInput = z.infer<typeof serverInputSchema>

export const SERVER_TOOL_DESCRIPTION =
  "Run commands and manage files on the owner's OTHER servers attached to this project (action=list first); not for your own working folder, where your shell and file tools run. exec runs bash -lc over SSH; read_file/write_file/upload/download/logs cover files and logs. Never print or store secrets."

const NOT_READY = new Set(["unreachable", "auth-failed", "host-key-changed", "host-key-unpinned", "secret-unavailable"])
const DEFAULT_EXEC_SEC = 120
const OUTPUT_LIMIT = 200_000

type Fail = { ok: false; error: string }
const fail = (error: string): Fail => ({ ok: false, error })

function summarize(s: ServerRecord, all: ServerRecord[]): AttachedServerSummary {
  return {
    id: s.id,
    name: s.name,
    host: s.host,
    user: s.username,
    status: s.status,
    viaServer: s.viaServerId ? (all.find((x) => x.id === s.viaServerId)?.name ?? s.viaServerId) : null,
  }
}

/** Resolve + reachability gate. Pool in-memory status wins over the stored one when it knows better. */
function resolveReady(chatId: string, ref: string | undefined, backend: ServersBackend): { server: ServerRecord } | Fail {
  if (!ref) return fail("server is required (id or name). Use action=list.")
  const res = resolveAttachedForChat(chatId, ref)
  if ("error" in res) return fail(res.error)
  const live = backend.pool.status(res.server.id)
  const status = live && live !== "unknown" ? live : res.server.status
  if (NOT_READY.has(status)) {
    return fail(SERVER_REFUSALS.notReachable(res.server.name, status, res.server.statusDetail ?? status))
  }
  return { server: res.server }
}

function insideRoots(roots: string[], real: string): boolean {
  return roots.some((root) => {
    const rel = relative(root, real)
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
  })
}

/** Confine a local path to the chat's project roots. `mustExist` false resolves via the parent directory. */
function confineLocal(chatId: string, input: string | undefined, mustExist: boolean): { path: string } | Fail {
  const roots = chatRoots(chatId)
  if (!roots.length) return fail("This chat has no project folder.")
  if (!input || !isAbsolute(input)) return fail("localPath must be an absolute path inside this chat's project folder.")
  let real: string
  try {
    if (mustExist || existsSync(input)) real = realpathSync(input)
    else real = join(realpathSync(dirname(input)), basename(input))
  } catch {
    return fail(mustExist ? `${input}: file not found` : `${input}: parent folder not found`)
  }
  if (!insideRoots(roots, real)) return fail(`${input}: outside this chat's project folder`)
  return { path: real }
}

function activity(chatId: string, serverId: string, action: string, detail: string): void {
  try {
    getRuntime().events.publish(SERVERS_ACTIVITY_CHANNEL, { chatId, serverId, action, detail: detail.slice(0, 200), at: Date.now() })
  } catch { /* best effort */ }
}

export async function runServerTool(rawInput: unknown, context: { chatId: string }): Promise<Record<string, unknown>> {
  const input = serverInputSchema.parse(rawInput)
  const projectId = projectIdForChat(context.chatId)
  if (!projectId) return fail(SERVER_REFUSALS.noProject)
  if (input.action === "list") {
    const attached = attachedServersForChat(context.chatId)
    if (!attached.length) return fail(SERVER_REFUSALS.noneAttached)
    return { ok: true, servers: attached.map((s) => summarize(s, attached)) }
  }
  const backend = getServersBackend()
  if (!backend) return fail("Server access is not available in this runtime.")
  const ready = resolveReady(context.chatId, input.server, backend)
  if ("ok" in ready) return ready
  const { server } = ready
  const pool = backend.pool

  switch (input.action) {
    case "exec": {
      if (!input.command) return fail("exec needs command.")
      // {{secret:NAME}} is filled in here, for the owner's server only; the output is redacted in toMcpContent.
      let sub: { command: string; stdin?: string; env?: Record<string, string> }
      try {
        const envKeys = Object.keys(input.env ?? {})
        const out = substituteSecrets([input.command, input.stdin ?? "", ...envKeys.map((k) => input.env![k]!)], { projectId, chatId: context.chatId })
        sub = {
          command: out[0]!,
          ...(input.stdin !== undefined ? { stdin: out[1]! } : {}),
          ...(input.env ? { env: Object.fromEntries(envKeys.map((k, i) => [k, out[2 + i]!])) } : {}),
        }
      } catch (error) {
        return fail(error instanceof Error ? error.message : "secret substitution failed")
      }
      activity(context.chatId, server.id, "exec", input.command)
      const r = await pool.exec({
        serverId: server.id,
        command: sub.command,
        cwd: input.cwd,
        env: sub.env,
        stdin: sub.stdin,
        timeoutMs: (input.timeoutSec ?? DEFAULT_EXEC_SEC) * 1000,
        maxOutputBytes: OUTPUT_LIMIT,
      })
      return {
        ok: r.exitCode === 0,
        exitCode: r.exitCode,
        stdout: r.stdout,
        stderr: r.stderr,
        stdoutTruncated: r.stdoutTruncated,
        stderrTruncated: r.stderrTruncated,
        timedOut: r.timedOut,
        durationMs: r.durationMs,
      }
    }
    case "read_file": {
      if (!input.path) return fail("read_file needs path.")
      activity(context.chatId, server.id, "read_file", input.path)
      const max = 5 * 1024 * 1024
      const buf = await pool.readFile(server.id, input.path, { maxBytes: max })
      const encoding = input.encoding ?? "utf8"
      return {
        ok: true,
        content: buf.toString(encoding === "base64" ? "base64" : "utf8"),
        encoding,
        bytes: buf.length,
        truncated: buf.length >= max,
      }
    }
    case "write_file": {
      if (!input.path) return fail("write_file needs path.")
      if (input.content === undefined) return fail("write_file needs content.")
      let content = input.content
      if (input.encoding !== "base64") {
        try { content = substituteSecrets([content], { projectId, chatId: context.chatId })[0]! } catch (error) {
          return fail(error instanceof Error ? error.message : "secret substitution failed")
        }
      }
      const data = Buffer.from(content, input.encoding === "base64" ? "base64" : "utf8")
      activity(context.chatId, server.id, "write_file", input.path)
      await pool.writeFile(server.id, input.path, data, { mode: input.mode ?? "0644", append: input.append, mkdirp: true })
      return { ok: true, bytes: data.length }
    }
    case "upload":
    case "download": {
      if (!input.remotePath) return fail(`${input.action} needs remotePath.`)
      const local = confineLocal(context.chatId, input.localPath, input.action === "upload")
      if ("ok" in local) return local
      activity(context.chatId, server.id, input.action, input.remotePath)
      if (input.action === "upload") await pool.upload(server.id, local.path, input.remotePath, { recursive: input.recursive })
      else await pool.download(server.id, input.remotePath, local.path, { recursive: input.recursive })
      return { ok: true, localPath: local.path, remotePath: input.remotePath }
    }
    case "logs": {
      const lines = input.lines ?? 200
      let command: string
      let source: "journalctl" | "file"
      if (input.unit) {
        source = "journalctl"
        command = `journalctl -u ${shQuote(input.unit)} -n ${lines} --no-pager${input.since ? ` --since ${shQuote(input.since)}` : ""}`
      } else if (input.path) {
        source = "file"
        command = `tail -n ${lines} -- ${shQuote(input.path)}`
      } else return fail("logs needs unit or path.")
      activity(context.chatId, server.id, "logs", input.unit ?? input.path ?? "")
      const r = await pool.exec({ serverId: server.id, command, timeoutMs: 60_000, maxOutputBytes: OUTPUT_LIMIT })
      if (r.exitCode !== 0) return fail(`logs failed (exit ${r.exitCode}): ${r.stderr.trim().slice(-500)}`)
      return { ok: true, lines: r.stdout, source }
    }
  }
}

// ---------------------------------------------------------------- wiring

type McpToolFactory = (name: string, description: string, shape: any, handler: (args: any) => Promise<any>) => any

/** Spread into createProjectMcpServer's tools. */
export function createServerMcpTools(tool: McpToolFactory, context: ProjectToolContext): any[] {
  return [
    tool(SERVER_TOOL_NAME, SERVER_TOOL_DESCRIPTION, serverToolShape, async (args: unknown) =>
      toMcpContent(await safely(() => runServerTool(args, context))),
    ),
  ]
}

/** Spread into every record createProjectAcpTools returns. */
export function createServerAcpTools(context: ProjectToolContext): Record<string, any> {
  return {
    [SERVER_TOOL_NAME]: aiTool({
      description: SERVER_TOOL_DESCRIPTION,
      inputSchema: z.object(serverToolShape),
      execute: async (args) => toMcpContent(await safely(() => runServerTool(args, context))),
    }),
  }
}
