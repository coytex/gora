/**
 * Agent tool `secrets`: list the NAMES of the secrets available to this chat and write chosen ones into an
 * .env-style file of the project. Values are never returned; the owner's vault is the only source.
 */
import { tool as aiTool } from "ai"
import { z } from "zod"
import { eq } from "drizzle-orm"
import { chats, getDatabase } from "../db"
import { chatRoots, safely, toMcpContent, type ProjectToolContext } from "../project-orchestrator/tools"
import { projectIdForChat } from "../servers/scope"
import { SECRET_NAME_RE } from "../../../shared/secrets/token"
import { resolveNamed } from "./resolve"
import { touch, visibleSecrets } from "./store"
import { writeEnvFile, WriteEnvError } from "./write-env"

export const SECRETS_TOOL_NAME = "secrets"

export const secretsToolShape = {
  action: z.enum(["list", "write_env"]).describe("list: names (and scope) of the secrets available to this project, never values. write_env: write NAME=value lines for the chosen names into a project-relative .env-style file and gitignore it."),
  names: z.array(z.string().regex(SECRET_NAME_RE)).min(1).max(50).optional().describe("write_env: secret names to write."),
  path: z.string().min(1).max(512).optional().describe("write_env: file relative to the project folder, default \".env\" (also .env.<name> or <name>.env)."),
  mode: z.enum(["merge", "replace"]).optional().describe("write_env: merge keeps other lines (default), replace rewrites the file."),
}
const inputSchema = z.object(secretsToolShape)

export const SECRETS_TOOL_DESCRIPTION =
  "The owner's secret vault. You never see values. action=list shows the available secret NAMES; action=write_env writes chosen secrets as NAME=value lines into a gitignored .env-style file of this project (default .env) so the app, docker --env-file or a script can read them. Do not read that file back."

type Fail = { ok: false; error: string }
const fail = (error: string): Fail => ({ ok: false, error })

export async function runSecretsTool(rawInput: unknown, context: { chatId: string }): Promise<Record<string, unknown>> {
  const input = inputSchema.parse(rawInput)
  // Hub chats have no project and get no secrets tool section: refuse here too.
  try {
    const kind = getDatabase().select({ kind: chats.kind }).from(chats).where(eq(chats.id, context.chatId)).get()?.kind
    if (kind === "hub") return fail("The secrets tool is not available in this chat.")
  } catch { /* unknown chat: the project lookup below decides */ }
  const projectId = projectIdForChat(context.chatId)
  if (input.action === "list") {
    return { ok: true, secrets: visibleSecrets(projectId).map(s => ({ name: s.name, scope: s.scope })) }
  }
  if (!input.names?.length) return fail("write_env needs names.")
  const roots = chatRoots(context.chatId)
  if (!roots.length) return fail("This chat has no project folder.")
  const { found, missing } = resolveNamed(projectId, [...new Set(input.names)])
  if (!found.length) return fail(`No such secrets: ${missing.join(", ")}. Ask the owner to add them in Settings > Secrets.`)
  try {
    const res = writeEnvFile({
      base: roots[0]!,
      path: input.path ?? ".env",
      values: found.map(f => ({ name: f.name, value: f.value })),
      mode: input.mode ?? "merge",
    })
    touch(found.map(f => f.id), "write_env", { chatId: context.chatId, tool: SECRETS_TOOL_NAME })
    return { ok: true, path: res.path, written: res.written, missing, gitignored: res.gitignored }
  } catch (error) {
    if (error instanceof WriteEnvError) return fail(error.message)
    return fail("write_env failed")
  }
}

type McpToolFactory = (name: string, description: string, shape: any, handler: (args: any) => Promise<any>) => any

/** Spread into createProjectMcpServer's tools. */
export function createSecretsMcpTools(tool: McpToolFactory, context: ProjectToolContext): any[] {
  return [
    tool(SECRETS_TOOL_NAME, SECRETS_TOOL_DESCRIPTION, secretsToolShape, async (args: unknown) =>
      toMcpContent(await safely(() => runSecretsTool(args, context))),
    ),
  ]
}

/** Spread into every record createProjectAcpTools returns. */
export function createSecretsAcpTools(context: ProjectToolContext): Record<string, any> {
  return {
    [SECRETS_TOOL_NAME]: aiTool({
      description: SECRETS_TOOL_DESCRIPTION,
      inputSchema: z.object(secretsToolShape),
      execute: async (args) => toMcpContent(await safely(() => runSecretsTool(args, context))),
    }),
  }
}
