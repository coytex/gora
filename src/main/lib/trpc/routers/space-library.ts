import { z } from "zod"
import { router, publicProcedure, splitProcedure } from "../index"
import * as library from "../../life/space-library"
import { ASSET_ID_PATTERN } from "../../assets/confine"
const page ={ offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(100).optional() }
export const spaceLibraryRouter = router({
  overview: publicProcedure.input(z.object({ spaceId: z.string().optional(), view: z.enum(["all", "favorites", "recent"]).default("all"), query: z.string().max(1000).optional(), ...page }))
    .query(({ input }) => library.libraryOverview(input)),
  visit: publicProcedure.input(z.object({ entryId: z.string() })).mutation(({ input }) => library.visitEntry(input.entryId)),
  pageLocation: publicProcedure.input(z.object({ entryId: z.string() })).query(({ input }) => library.pageLocation(input.entryId)),
  children: publicProcedure.input(z.object({ entryId: z.string() })).query(({ input }) => library.listChildPages(input.entryId)),
  parentSet: publicProcedure.input(z.object({ entryId: z.string(), parentEntryId: z.string().nullable(), expectedRevision: z.number().int().nonnegative().optional() }))
    .mutation(({ input }) => library.setPageParent(input)),
  childCreate: publicProcedure.input(z.object({ parentEntryId: z.string(), title: z.string().trim().min(1).max(1000), contentMarkdown: z.string().max(2_000_000).optional(), expectedRevision: z.number().int().nonnegative().optional() }))
    .mutation(({ input }) => library.createChildPage(input)),
  commentsList: publicProcedure.input(z.object({ entryId: z.string(), includeDeleted: z.boolean().optional() })).query(({ input }) => library.listPageComments(input.entryId,input.includeDeleted)),
  commentAdd: publicProcedure.input(z.object({ entryId: z.string(), body: z.string().trim().min(1).max(20000), revision: z.number().int().nonnegative(), quote: z.string().max(2_000_000).optional(), from: z.number().int().nonnegative().optional(), to: z.number().int().nonnegative().optional() }))
    .mutation(({ input }) => library.addPageComment(input)),
  commentResolve: publicProcedure.input(z.object({ id: z.string(), resolved: z.boolean() })).mutation(({ input }) => library.resolvePageComment(input)),
  commentRestore: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => library.restorePageComment(input.id)),
  commentDelete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => library.deletePageComment(input.id)),
  sourcesList: publicProcedure.input(z.object({ spaceId: z.string(), includeDeleted: z.boolean().optional(), deletedOnly: z.boolean().optional(), ...page })).query(({ input }) => library.listSpaceSources(input)),
  /** Local mode: native picker. With `uploadId` (S15 server half): attach an upload committed for this space. */
  sourcesImport: splitProcedure.input(z.object({ spaceId: z.string(), uploadId: z.string().regex(ASSET_ID_PATTERN).optional() })).mutation(({ input }) =>
    input.uploadId
      ? { canceled: false as const, items: [library.importSpaceSource({ spaceId: input.spaceId, uploadId: input.uploadId })], errors: [] as { name: string; message: string }[] }
      : library.pickSpaceSources(input.spaceId)),
  sourceLink: publicProcedure.input(z.object({ spaceId: z.string(), name: z.string().trim().min(1).max(1000), url: z.string().url().max(8000) })).mutation(({ input }) => library.addSpaceSourceLink(input)),
  sourceRead: publicProcedure.input(z.object({ id: z.string(), from: z.number().int().nonnegative().optional(), to: z.number().int().nonnegative().optional() })).query(({ input }) => library.readSpaceSource(input)),
  sourceOpen: splitProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => library.openSpaceSource(input.id)),
  sourceRestore: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => library.restoreSpaceSource(input.id)),
  sourceDelete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => library.deleteSpaceSource(input.id)),
})
