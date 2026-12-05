/**
 * Provider sign-in desktop half (S16, design: "Provider login starts a
 * server-owned authorization flow; browser opening … happen on the Mac.
 * Mac-local credentials are not silently uploaded").
 *
 *   - `providerConnect.openUrl`: the PTY login sessions (Claude `setup-token`,
 *     `codex login --device-auth`, `kimi login`, ACP terminal logins) run on
 *     the server, so the session and the URLs it printed live there; the Mac
 *     fetches the session by id and opens the chosen URL in its own browser.
 *
 * Nothing here reads `~/.codex` / `~/.claude` on the Mac or sends anything
 * but ids; the session views the server answers never carry a token.
 */
import { z } from "zod"
import { publicProcedure } from "../../lib/trpc"
import { serverQuery } from "./common"
import type { SplitProcedureFactories } from "./types"

/** `providerConnect.getSession` as the desktop half needs it. */
interface PtyLoginSessionView {
  id: string
  state: "running" | "success" | "error" | "cancelled"
  urls: string[]
}

export const providerLoginSplit: SplitProcedureFactories = {
  "providerConnect.openUrl": (deps) =>
    publicProcedure
      .input(z.object({ id: z.string(), index: z.number().int().min(0).max(7).default(0) }))
      .mutation(async ({ input }): Promise<{ opened: true }> => {
        // Only URLs the server-side session itself printed can be opened here.
        const session = await serverQuery<PtyLoginSessionView | null>(deps, "providerConnect.getSession", { id: input.id })
        const url = session?.urls?.[input.index]
        if (!url) throw new Error("No sign-in link yet.")
        await deps.native.openExternal(url)
        return { opened: true }
      }),
}
