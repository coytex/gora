/**
 * `presentations.*`: what the chat deck card needs besides the deck JSON (an asset): the preview font and the PPTX / PDF
 * export of a snapshot. The exported file becomes a chat file asset the card then saves with the normal download.
 */
import { readFileSync } from "node:fs"
import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { getAssetStore } from "../../assets/service"
import { DECK_ASSET_KIND, resolveTheme, type Deck } from "../../../../shared/presentations/schema"
import { exportPptx } from "../../presentations/export-pptx"
import { presentationBrowser, renderPdf } from "../../presentations/export-pdf"
import { presentationFontCss } from "../../presentations/fonts"
import { portableFileName } from "../../chat-files/service"
import { router, publicProcedure } from "../index"

const assetId = z.string().regex(/^[a-z0-9]{8,64}$/i)
const MIME = { pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", pdf: "application/pdf" } as const

export const presentationsRouter = router({
  /** `@font-face` CSS (PT Sans, base64) for the card's iframe. */
  fontCss: publicProcedure.query(() => presentationFontCss()),

  /** Render a deck snapshot to PPTX or PDF; returns the new chat-file asset. */
  export: publicProcedure.input(z.object({ assetId, format: z.enum(["pptx", "pdf"]) })).mutation(async ({ input }) => {
    const store = getAssetStore()
    const file = store.resolveFile(input.assetId.toLowerCase())
    if (!file || file.record.kind !== DECK_ASSET_KIND) throw new TRPCError({ code: "NOT_FOUND", message: "deck not found" })
    const deck = JSON.parse(readFileSync(file.path, "utf8")) as Deck
    let bytes: Buffer
    if (input.format === "pptx") bytes = await exportPptx(deck, resolveTheme(deck.theme))
    else {
      const browser = presentationBrowser()
      if (!browser) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "PDF needs the headless browser, which is not installed here" })
      bytes = await renderPdf(deck, browser)
    }
    const slug = portableFileName(deck.title).replace(/\.[A-Za-z0-9]{1,12}$/, "") || "presentation"
    const name = `${slug}.${input.format}`
    const record = store.createFromBufferSync({ kind: "chat-file", ownerType: "chat", ownerId: file.record.ownerId, name, mime: MIME[input.format], data: bytes })
    return { assetId: record.id, name }
  }),
})
