/**
 * `chats.exportChat` desktop half (S16): the export content (markdown /
 * text / json with the chat's server-side project path) is rendered by the
 * server; the renderer's `export-chat.ts` then saves it on the Mac through
 * its own download link, exactly as in local mode — so this half is the typed
 * forwarder and nothing else saves a second copy.
 */
import { z } from "zod"
import { publicProcedure } from "../../lib/trpc"
import { serverQuery } from "./common"
import type { SplitProcedureFactories } from "./types"

export const chatsExportSplit: SplitProcedureFactories = {
  "chats.exportChat": (deps) =>
    publicProcedure
      .input(
        z.object({
          chatId: z.string(),
          subChatId: z.string().optional(),
          format: z.enum(["json", "markdown", "text"]).default("markdown"),
        }),
      )
      .query(({ input }) => serverQuery(deps, "chats.exportChat", input)),
}
