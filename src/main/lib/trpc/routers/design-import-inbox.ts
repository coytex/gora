/**
 * `designImportInbox.write`: the project's design import inbox, `.gora/design/import/<stamp>/` (`export.json` plus `media/` and
 * `renders/`). The desktop window puts there what the Gora Export plugin sent; the canvas importer reads it from the server.
 * Owner-only, one file per call in order (chunks by offset), names checked to a fixed shape so nothing escapes the folder.
 */
import { TRPCError } from "@trpc/server"
import { mkdir, open, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { router } from "../index"
import { ownerProcedure, projectId, projectOf } from "./design-shared"

export const INBOX_DIR = join(".gora", "design", "import")
export const INBOX_CHUNK_BASE64_MAX = 8_000_000
export const INBOX_FILE_MAX = 260 * 1024 * 1024

export const inboxStamp = z.string().regex(/^\d{8}-\d{6}(?:-\d{1,3})?$/)
export const inboxPath = z.string().regex(/^(?:export\.json|(?:media|renders)\/[A-Za-z0-9_-]{1,64}\.(?:png|jpg|gif|webp|bin))$/)

export async function writeInboxChunk(projectDir: string, input: { stamp: string; path: string; offset: number; base64: string }): Promise<{ size: number }> {
  const bytes = Buffer.from(input.base64, "base64")
  if (input.offset + bytes.length > INBOX_FILE_MAX) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "The file is too large for the import inbox" })
  const file = join(projectDir, INBOX_DIR, input.stamp, input.path)
  await mkdir(dirname(file), { recursive: true })
  if (input.offset > 0) {
    const have = await stat(file).then((s) => s.size, () => -1)
    if (have !== input.offset) throw new TRPCError({ code: "CONFLICT", message: `Chunk out of order: the file has ${have} bytes, the chunk starts at ${input.offset}` })
  }
  const handle = await open(file, input.offset === 0 ? "w" : "r+")
  try { await handle.write(bytes, 0, bytes.length, input.offset) } finally { await handle.close() }
  return { size: input.offset + bytes.length }
}

export const designImportInboxRouter = router({
  write: ownerProcedure
    .input(z.object({ projectId, stamp: inboxStamp, path: inboxPath, offset: z.number().int().min(0).max(INBOX_FILE_MAX), base64: z.string().max(INBOX_CHUNK_BASE64_MAX) }).strict())
    .mutation(async ({ ctx, input }) => {
      const project = projectOf(ctx, input.projectId)
      return writeInboxChunk(project.path, input)
    }),
})
