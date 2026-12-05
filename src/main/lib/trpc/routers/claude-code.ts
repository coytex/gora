import { TRPCError } from "@trpc/server"
import { z } from "zod"
import type { ClaudeCodeStatus } from "../../../../shared/claude-code"
import { ClaudeCodeError } from "../../claude/cli-dist"
import type { ClaudeCodeManager } from "../../claude/cli-manager"
import { getClaudeCodeManager } from "../../claude/cli-service"
import { publicProcedure, router } from "../index"

const checkInput = z.object({ force: z.boolean().optional() }).strict()
/** `previous`, `image` or a version number: the only things a rollback can name. */
const rollbackInput = z.object({ target: z.string().regex(/^(previous|image|\d+\.\d+\.\d+)$/) }).strict()

/** Codes the card words itself; a raw error text (it may carry a path) never leaves the server. */
function guarded<T>(action: () => T | Promise<T>): Promise<T> {
  return Promise.resolve().then(action).catch((error) => {
    throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof ClaudeCodeError ? error.code : "failed" })
  })
}

/**
 * «Claude Code на сервере»: the CLI version agents run on the server.
 * `status` is a cheap read; every other call is owner-only (device-role-map).
 * `update` starts in the background and answers with the status at once, the
 * card polls `status` while the job works.
 */
export function createClaudeCodeRouter(manager: () => ClaudeCodeManager = getClaudeCodeManager) {
  return router({
    status: publicProcedure.query((): ClaudeCodeStatus => manager().status()),
    checkLatest: publicProcedure.input(checkInput).mutation(({ input }) => guarded(() => manager().checkLatest(input))),
    update: publicProcedure.mutation(() => guarded(() => manager().startUpdate())),
    rollback: publicProcedure.input(rollbackInput).mutation(({ input }) => guarded(() => manager().rollback(input.target))),
  })
}

export const claudeCodeRouter = createClaudeCodeRouter()
