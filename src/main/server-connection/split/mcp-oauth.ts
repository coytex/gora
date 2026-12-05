/**
 * `claude.startMcpOAuth` / `getMcpAuthStatus` desktop halves and the OAuth
 * callback relay (S16). The flow is server-owned: `claude.beginMcpOAuth`
 * prepares it (metadata, PKCE, pending state) and answers the authorization
 * URL, the Mac opens that URL, the browser's redirect lands on the Mac's
 * loopback listener (src/main/index.ts, port 21321/21322) which relays
 * `code`/`state` to `claude.completeMcpOAuth`, and the Mac polls
 * `claude.getMcpOAuthFlow` until the server reports the outcome. The tokens
 * are written into the server's ~/.claude.json and never pass through here.
 */
import { z } from "zod"
import { publicProcedure } from "../../lib/trpc"
import { DEFAULT_OAUTH_POLL_MS, DEFAULT_OAUTH_TIMEOUT_MS, serverMutation, serverQuery, sleep } from "./common"
import type { SplitDeps, SplitProcedureFactories } from "./types"

type BeginResult = { success: true; authUrl: string; state: string } | { success: false; error?: string }
type FlowStatus = { status: "pending" } | { status: "success" } | { status: "error"; error: string } | { status: "unknown" }

const mcpTarget = z.object({ serverName: z.string(), projectPath: z.string() })
/** A project's own login (per-project auth) is passed through to the server unchanged. */
const mcpOAuthTarget = mcpTarget.extend({
  credential: z.object({ engine: z.enum(["claude", "codex"]), origin: z.string(), projectPath: z.string() }).optional(),
})

/** Hand a callback the Mac received to the server that owns the flow. */
export async function relayMcpOAuthCallback(
  deps: Pick<SplitDeps, "client">,
  code: string,
  state: string,
): Promise<{ accepted: boolean }> {
  return serverMutation<{ accepted: boolean }>(deps as SplitDeps, "claude.completeMcpOAuth", { code, state })
}

export const mcpOAuthSplit: SplitProcedureFactories = {
  "claude.startMcpOAuth": (deps) =>
    publicProcedure.input(mcpOAuthTarget).mutation(async ({ input, signal }): Promise<{ success: boolean; error?: string }> => {
      const begun = await serverMutation<BeginResult>(deps, "claude.beginMcpOAuth", input)
      if (!begun.success) return { success: false, error: begun.error ?? "The server could not start the authorization flow" }
      try {
        await deps.native.openExternal(begun.authUrl)
      } catch (error) {
        deps.log(`[server-connection] could not open the MCP authorization URL on this Mac: ${error instanceof Error ? error.message : String(error)}`)
      }
      const pollMs = deps.timing?.oauthPollMs ?? DEFAULT_OAUTH_POLL_MS
      const deadline = Date.now() + (deps.timing?.oauthTimeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS)
      while (Date.now() < deadline) {
        await sleep(pollMs, signal)
        const flow = await serverQuery<FlowStatus>(deps, "claude.getMcpOAuthFlow", { state: begun.state }, signal)
        if (flow.status === "success") return { success: true }
        if (flow.status === "error") return { success: false, error: flow.error }
        if (flow.status === "unknown") return { success: false, error: "The server no longer knows this authorization flow" }
      }
      return { success: false, error: "OAuth timeout" }
    }),

  "claude.getMcpAuthStatus": (deps) =>
    publicProcedure.input(mcpTarget).query(({ input }) => serverQuery(deps, "claude.getMcpAuthStatus", input)),
}
