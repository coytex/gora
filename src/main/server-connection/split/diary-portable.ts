/**
 * `diary.markdownImport` / `markdownExport` desktop halves (S16).
 *
 * Import: Markdown files are picked and read on the Mac; the pictures they
 * reference relatively (confined to the file's folder, like the local
 * importer) are uploaded as `diary-attachment` assets of an import batch,
 * and the server creates the entries from content + `{ref → uploadId}`
 * (`diary.importMarkdownFiles`), rewriting the references to gora-asset://.
 *
 * Export: the server renders portable Markdown plus the asset ids
 * (`diary.exportMarkdownBundle`); the Mac shows the save dialog / folder
 * picker, writes the files and downloads the assets next to them.
 */
import { randomBytes } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { basename, dirname, extname, join } from "node:path"
import { z } from "zod"
import { assertSafeRelativePath } from "../../lib/assets/confine"
import { DIARY_ATTACHMENT_KIND, DIARY_IMPORT_OWNER } from "../../lib/assets/ids"
import { collectMarkdownAssetRefs } from "../../lib/life/markdown-refs"
import { publicProcedure } from "../../lib/trpc"
import { dialogWindowId, serverMutation, serverQuery } from "./common"
import { downloadAssetTo } from "./download"
import type { SplitDeps, SplitProcedureFactories } from "./types"
import { uploadFileAsset } from "./upload-client"

interface PortableFile {
  path: string
  content: string
  assets: Array<{ path: string; assetId: string }>
}

interface Bundle {
  files: PortableFile[]
  warnings: string[]
}

/** `root/<relative>` after refusing anything that is not a plain relative path. */
function under(root: string, relative: string): string {
  assertSafeRelativePath(relative)
  return join(root, ...relative.split("/"))
}

async function writeBundle(deps: SplitDeps, root: string, bundle: Bundle, override?: { singleFilePath: string }) {
  for (const file of bundle.files) {
    const target = override?.singleFilePath ?? under(root, file.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, file.content, "utf8")
    for (const asset of file.assets) {
      await downloadAssetTo(deps, asset.assetId, under(root, asset.path))
    }
  }
}

export const diaryPortableSplit: SplitProcedureFactories = {
  "diary.markdownImport": (deps) =>
    publicProcedure
      .input(z.object({ spaceId: z.string().optional(), folderId: z.string().nullable().optional() }))
      .mutation(async ({ input, ctx }) => {
        const picked = await deps.native.pickFiles({
          multiple: true,
          filters: [{ name: "Markdown", extensions: ["md"] }],
          windowId: dialogWindowId(ctx),
        })
        if (!picked) return { canceled: true as const, entries: [] as unknown[] }
        const batchId = `${Date.now().toString(36)}${randomBytes(6).toString("hex")}`
        const files: Array<{ name: string; content: string; assets: Array<{ ref: string; uploadId: string }> }> = []
        for (const path of picked) {
          if (extname(path).toLowerCase() !== ".md") throw new Error("Only Markdown files are supported")
          const content = await readFile(path, "utf8")
          const { assets } = collectMarkdownAssetRefs(content, dirname(path))
          const uploads: Array<{ ref: string; uploadId: string }> = []
          for (const [ref, source] of assets) {
            const asset = await uploadFileAsset(deps, source, {
              kind: DIARY_ATTACHMENT_KIND,
              ownerType: DIARY_IMPORT_OWNER,
              ownerId: batchId,
            })
            uploads.push({ ref, uploadId: asset.id })
          }
          files.push({ name: basename(path), content, assets: uploads })
        }
        return serverMutation(deps, "diary.importMarkdownFiles", {
          spaceId: input.spaceId,
          folderId: input.folderId,
          files,
        })
      }),

  "diary.markdownExport": (deps) =>
    publicProcedure
      .input(z.object({ entryId: z.string().optional(), spaceId: z.string().optional(), folderId: z.string().optional() }))
      .mutation(async ({ input, ctx }) => {
        if (input.entryId) {
          // The server knows the title; the asset folder follows the name the owner saves under.
          const suggested = await serverQuery<Bundle>(deps, "diary.exportMarkdownBundle", { entryId: input.entryId })
          const suggestedName = suggested.files[0]?.path ?? "entry.md"
          const chosen = await deps.native.saveFile({
            defaultPath: suggestedName,
            filters: [{ name: "Markdown", extensions: ["md"] }],
            windowId: dialogWindowId(ctx),
          })
          if (!chosen) return { canceled: true as const }
          const base = basename(chosen, ".md")
          const bundle =
            base === basename(suggestedName, ".md")
              ? suggested
              : await serverQuery<Bundle>(deps, "diary.exportMarkdownBundle", { entryId: input.entryId, baseName: base })
          await writeBundle(deps, dirname(chosen), bundle, { singleFilePath: chosen })
          return { canceled: false as const, success: true as const, path: chosen, warnings: bundle.warnings }
        }
        if (!input.spaceId && !input.folderId) throw new Error("Select entry, folder or space")
        const root = await deps.native.pickDirectory({ createDirectory: true, windowId: dialogWindowId(ctx) })
        if (!root) return { canceled: true as const }
        const bundle = await serverQuery<Bundle>(deps, "diary.exportMarkdownBundle", {
          spaceId: input.spaceId,
          folderId: input.folderId,
        })
        await writeBundle(deps, root, bundle)
        return { canceled: false as const, success: true as const, count: bundle.files.length, path: root, warnings: bundle.warnings }
      }),
}
