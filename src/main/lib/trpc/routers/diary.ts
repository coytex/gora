import { TRPCError } from "@trpc/server"
import { localizeSeeded } from "../../seeded-names"
import { z } from "zod"
import { router, publicProcedure, splitProcedure } from "../index"
import { rewriteDiaryLinks } from "../../life/diary-links"
import * as diaryWorkspace from "../../life/diary-workspace"
import * as diaryPortable from "../../life/diary-portable"
import * as diaryLife from "../../life/diary"
import * as diaryMedia from "../../life/diary-media"
import { getTodayAdvice, refreshAiAdviceTip } from "../../life/advice"
import { getTodayOverview } from "../../life/today-overview"
import { viewerOf } from "../../project-visibility"
import { ASSET_ID_PATTERN } from "../../assets/confine"

const spaceIdentity = {
  icon: z.string().max(40).nullable().optional(), color: z.string().max(32).nullable().optional(),
  defaultAgentId: z.string().max(100).nullable().optional(), defaultProvider: z.string().max(80).nullable().optional(), defaultModel: z.string().max(200).nullable().optional(),
}
const attachmentType = z.enum(["image", "video", "audio", "file"])

export const diaryRouter = router({
  organizationTrash: publicProcedure.query(() => diaryWorkspace.diaryOrganizationTrash()),
  rewriteLinks: publicProcedure.input(z.object({entryId:z.string(),oldTitle:z.string().min(1),newTitle:z.string().min(1),expectedRevision:z.number().int().nonnegative()})).mutation(({input})=>rewriteDiaryLinks(input)),
  draftScope: publicProcedure.query(()=>diaryWorkspace.diaryDraftScope()),
  folderHistoryList: publicProcedure.input(z.object({folderId:z.string()})).query(({input})=>diaryWorkspace.listDiaryFolderHistory(input.folderId)),
  folderHistoryRestore: publicProcedure.input(z.object({id:z.string(),historyId:z.string(),expectedRevision:z.number().int().nonnegative()})).mutation(({input})=>diaryWorkspace.restoreDiaryFolder(input)),
  spaceHistoryList: publicProcedure.input(z.object({spaceId:z.string()})).query(({input})=>diaryWorkspace.listDiaryHistory("space:"+input.spaceId)),
  spaceHistoryRestore: publicProcedure.input(z.object({id:z.string(),historyId:z.string()})).mutation(({input})=>diaryWorkspace.restoreDocumentSpace(input)),
  spacesList: publicProcedure.query(() => diaryWorkspace.listDocumentSpaces().map((s) => localizeSeeded(s))),
  spacesCreate: publicProcedure.input(z.object({name:z.string().min(1),description:z.string().optional(),instructions:z.string().optional(),...spaceIdentity})).mutation(({input})=>diaryWorkspace.createDocumentSpace(input)),
  spacesUpdate: publicProcedure.input(z.object({id:z.string(),name:z.string().min(1).optional(),description:z.string().optional(),instructions:z.string().optional(),position:z.number().int().optional(),...spaceIdentity})).mutation(({input})=>localizeSeeded(diaryWorkspace.updateDocumentSpace(input))),
  spacesDelete: publicProcedure.input(z.object({id:z.string(),moveToSpaceId:z.string().optional(),withContents:z.boolean().optional()})).mutation(({input})=>diaryWorkspace.deleteDocumentSpace(input)),
  historyList: publicProcedure.input(z.object({entryId:z.string()})).query(({input})=>diaryWorkspace.listDiaryHistory(input.entryId)),
  historyRestore: publicProcedure.input(z.object({id:z.string(),historyId:z.string(),expectedRevision:z.number().int().nonnegative()})).mutation(({input})=>diaryLife.restoreDiaryEntry(input)),
  draftGet: publicProcedure.input(z.object({entryId:z.string()})).query(({input})=>diaryWorkspace.getDiaryDraft(input.entryId)),
  draftSave: publicProcedure.input(z.object({entryId:z.string(),contentMarkdown:z.string(),baseRevision:z.number().int().nonnegative(),version:z.number().int().nonnegative(),title:z.string().optional()})).mutation(({input})=>diaryWorkspace.saveDiaryDraft(input)),
  draftDelete: publicProcedure.input(z.object({entryId:z.string(),version:z.number().optional()})).mutation(({input})=>diaryWorkspace.deleteDiaryDraft(input.entryId,input.version)),
  markdownImport: splitProcedure.input(z.object({spaceId:z.string().optional(),folderId:z.string().nullable().optional()})).mutation(({input})=>diaryPortable.pickImportMarkdown(input)),
  markdownExport: splitProcedure.input(z.object({entryId:z.string().optional(),spaceId:z.string().optional(),folderId:z.string().optional()})).mutation(({input})=>diaryPortable.pickExportMarkdown(input)),
  /** Server half of `diary.markdownImport` (S16): documents by content, pictures as committed import uploads. */
  importMarkdownFiles: publicProcedure.input(z.object({spaceId:z.string().optional(),folderId:z.string().nullable().optional(),files:z.array(z.object({name:z.string().min(1).max(1024),content:z.string().max(20_000_000),assets:z.array(z.object({ref:z.string().min(1).max(4096),uploadId:z.string().regex(ASSET_ID_PATTERN)})).max(500).optional()})).min(1).max(200)})).mutation(({input})=>diaryPortable.importMarkdownUploads(input.files,{spaceId:input.spaceId,folderId:input.folderId})),
  /** Server half of `diary.markdownExport` (S16): files as content plus the asset ids the desktop downloads next to them. */
  exportMarkdownBundle: publicProcedure.input(z.object({entryId:z.string().optional(),spaceId:z.string().optional(),folderId:z.string().optional(),baseName:z.string().min(1).max(255).optional()})).query(({input})=>diaryPortable.exportMarkdownBundle(input)),
  foldersList: publicProcedure.input(z.object({spaceId:z.string().optional()}).optional()).query(({input}) => diaryLife.listDiaryFolders(input)),

  foldersCreate: publicProcedure
    .input(
      z.object({
        spaceId: z.string().optional(),
        name: z.string().min(1),
        icon: z.string().nullable().optional(),
        parentId: z.string().nullable().optional(),
        position: z.number().optional(),
        hiddenFromList: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => diaryLife.createDiaryFolder(input)),

  foldersUpdate: publicProcedure
    .input(
      z.object({
        id: z.string(),
        expectedRevision: z.number().int().optional(),
        spaceId: z.string().optional(),
        name: z.string().optional(),
        icon: z.string().nullable().optional(),
        parentId: z.string().nullable().optional(),
        position: z.number().optional(),
        hiddenFromList: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => diaryLife.updateDiaryFolder(input)),

  foldersDelete: publicProcedure
    .input(z.object({ id: z.string(), expectedRevision: z.number().int().optional() }))
    .mutation(({ input }) => diaryLife.deleteDiaryFolder(input.id, { expectedRevision: input.expectedRevision })),

  entriesList: publicProcedure
    .input(
      z
        .object({
          spaceId: z.string().optional(),
          offset: z.number().int().nonnegative().optional(),
          deletedOnly: z.boolean().optional(),
          includeHidden: z.boolean().optional(),
          folderId: z.string().nullable().optional(),
          search: z.string().optional(),
          pinned: z.boolean().optional(),
          limit: z.number().int().min(1).max(1000).optional(),
        })
        .optional(),
    )
    // The list view renders title/date only; bodies come from entriesGet.
    .query(({ input }) =>
      diaryLife.listDiaryEntries({ ...input, omitContent: true }),
    ),

  entriesGet: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(({ input }) => diaryLife.getDiaryEntry(input.id)),

  entriesCreate: publicProcedure
    .input(
      z.object({
        spaceId: z.string().optional(),
        contentMarkdown: z.string().optional(),
        title: z.string().min(1),
        content: z.string().optional().default(""),
        contentHtml: z.string().nullable().optional(),
        folderId: z.string().nullable().optional(),
        mood: z.number().nullable().optional(),
        moodEnergy: z.number().nullable().optional(),
        moodStress: z.number().nullable().optional(),
        attachments: z.array(z.unknown()).optional(),
        aiCanEdit: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => diaryLife.createDiaryEntry(input)),

  entriesUpdate: publicProcedure
    .input(
      z.object({
        id: z.string(),
        spaceId: z.string().optional(),
        contentMarkdown: z.string().optional(),
        resolveLegacyConflict: z.boolean().optional(),
        expectedTitle: z.string().optional(),
        expectedMarkdown: z.string().optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        title: z.string().optional(),
        content: z.string().optional(),
        contentHtml: z.string().nullable().optional(),
        folderId: z.string().nullable().optional(),
        isPinned: z.boolean().optional(),
        isFavorite: z.boolean().optional(),
        mood: z.number().nullable().optional(),
        moodEnergy: z.number().nullable().optional(),
        moodStress: z.number().nullable().optional(),
        attachments: z.array(z.unknown()).optional(),
        aiCanEdit: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => diaryLife.updateDiaryEntry(input)),

  entriesDelete: publicProcedure
    .input(z.object({ id: z.string(), expectedRevision: z.number().int().optional() }))
    .mutation(({ input }) => diaryLife.deleteDiaryEntry(input.id, { expectedRevision: input.expectedRevision })),

  lifeOverview: publicProcedure
    .input(z.object({ days: z.number().optional() }).optional())
    .query(({ input }) => diaryLife.lifeOverview(input?.days ?? 30)),

  /** Today-strip tips — rules + cached AI tip */
  adviceToday: publicProcedure.query(() => getTodayAdvice()),

  /** Regenerate the one-shot AI recommendation for today */
  adviceRefresh: publicProcedure.mutation(() => refreshAiAdviceTip()),
  /** The Today home in one read; the caller's local day (the server runs in UTC). */
  todayOverview: publicProcedure
    .input(z.object({ today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startMs: z.number(), endMs: z.number() }))
    .query(({ ctx, input }) => getTodayOverview(input, undefined, viewerOf(ctx))),

  onThisDay: publicProcedure
    .input(z.object({ date: z.string().optional() }).optional())
    .query(({ input }) => {
      const d = input?.date ? new Date(input.date) : new Date()
      return diaryLife.onThisDay(d)
    }),

  generateTitle: publicProcedure
    .input(z.object({ content: z.string() }))
    .mutation(({ input }) => ({
      title: diaryLife.generateDiaryTitle(input.content),
    })),

  /** Copy a local file (or base64) into userData/diary-media/{entryId}/ */
  addAttachment: splitProcedure
    .input(
      z.union([
        z.object({
          entryId: z.string(),
          sourcePath: z.string().min(1),
          sourceUrl: z.string().optional(),
          type: attachmentType.optional(),
        }),
        z.object({
          entryId: z.string(),
          name: z.string().min(1),
          // ~200 MB of binary data once base64-decoded
          dataBase64: z.string().min(1).max(280_000_000),
          mimeType: z.string().optional(),
          sourceUrl: z.string().optional(),
        }),
        z.object({
          entryId: z.string(),
          /** Open native file picker and attach selected files */
          pick: z.literal(true),
        }),
        z.object({
          entryId: z.string(),
          /** Server half of the split (S15): an upload committed via POST /uploads/:id/commit for this entry. */
          uploadId: z.string().regex(ASSET_ID_PATTERN),
          sourceUrl: z.string().optional(),
          type: attachmentType.optional(),
        }),
      ]),
    )
    .mutation(async ({ input, ctx }) => {
      if ("pick" in input && input.pick) {
        return diaryMedia.pickAndAddAttachment(input.entryId)
      }
      if ("sourcePath" in input && ctx.identity.kind === "device") {
        // A device's paths are Mac paths: upload the file instead (desktop split, S16).
        throw new TRPCError({ code: "BAD_REQUEST", message: "A server runtime takes attachments as uploads (uploadId), not as paths" })
      }
      if ("uploadId" in input) {
        const attachment = diaryMedia.attachUploadedAsset(input.entryId, input.uploadId, {
          sourceUrl: input.sourceUrl,
          type: input.type,
        })
        return {
          canceled: false as const,
          added: [attachment],
          attachments: diaryMedia.listEntryAttachments(input.entryId),
        }
      }
      if ("sourcePath" in input) {
        const attachment = await diaryMedia.addAttachmentFromPathAsync(
          input.entryId,
          input.sourcePath,
          { sourceUrl: input.sourceUrl, type: input.type },
        )
        return {
          canceled: false as const,
          added: [attachment],
          attachments: diaryMedia.listEntryAttachments(input.entryId),
        }
      }
      if ("dataBase64" in input) {
        const attachment = await diaryMedia.addAttachmentFromBase64Async(input.entryId, {
          name: input.name,
          dataBase64: input.dataBase64,
          mimeType: input.mimeType,
          sourceUrl: input.sourceUrl,
        })
        return {
          canceled: false as const,
          added: [attachment],
          attachments: diaryMedia.listEntryAttachments(input.entryId),
        }
      }
      throw new Error("Invalid attachment input")
    }),

  removeAttachment: publicProcedure
    .input(z.object({ entryId: z.string(), attachmentId: z.string() }))
    .mutation(({ input }) =>
      diaryMedia.removeAttachment(input.entryId, input.attachmentId),
    ),

  /** Download YouTube via system yt-dlp; keeps sourceUrl; leaves link in body. */
  downloadYoutube: publicProcedure
    .input(
      z.object({
        entryId: z.string(),
        url: z.string().url(),
        format: z.enum(["audio", "video"]),
      }),
    )
    .mutation(async ({ input }) => {
      const attachment = await diaryMedia.downloadYoutube(
        input.entryId,
        input.url,
        input.format,
      )
      return {
        attachment,
        attachments: diaryMedia.listEntryAttachments(input.entryId),
      }
    }),
})
