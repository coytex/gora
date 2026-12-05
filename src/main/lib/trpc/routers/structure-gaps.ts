/**
 * `structure.scannerGaps*` procedures: the scanner-gap tracker (src/main/lib/structure/scanner-gaps.ts) and its
 * link to the vendor. Spread into `structureRouter`, so they are published as `structure.<name>`.
 */
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { assertDevicePath } from "../../device-file-scope"
import { getDatabase, projects } from "../../db"
import { buildGapReport, listScannerGaps, setScannerGapStatus } from "../../structure/scanner-gaps"
import { getUpstreamView, sendScannerGapExample, setUpstreamEnabled } from "../../structure/scanner-gaps-upstream"
import { canSeeProject, isMemberViewer, viewerOf, type Viewer } from "../../project-visibility"
import { publicProcedure } from "../index"

/** Examples of other installs carry a synthetic `install:` id: they are not one of this server's projects. */
const isLocalExample = (projectId: string | undefined): projectId is string => !!projectId && !projectId.startsWith("install:")

/** A team member must not read or change a pattern that has an example from a project hidden from them. */
function gapHiddenFrom(viewer: Viewer, gap: { examples: { projectId?: string }[] }): boolean {
  return isMemberViewer(viewer) && gap.examples.some((e) => isLocalExample(e.projectId) && !canSeeProject(viewer, e.projectId))
}

const gapId = z.string().regex(/^[0-9a-f]{16}$/)

export const scannerGapsProcedures = {
  scannerGaps: publicProcedure
    .input(z.object({ projectId: z.string().min(1).max(200).optional() }).strict().optional())
    .query(({ ctx, input }) => {
      if (input?.projectId) {
        const project = getDatabase().select({ path: projects.path }).from(projects).where(eq(projects.id, input.projectId)).get()
        if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" })
        assertDevicePath(ctx, project.path)
      }
      const listed = listScannerGaps({ projectId: input?.projectId })
      const viewer = viewerOf(ctx)
      if (!isMemberViewer(viewer)) return listed
      // A member sees only the examples of projects shared with them, and no pattern whose examples are all hidden.
      const gaps = listed.gaps
        .map((g) => ({ hadLocal: g.examples.some((e) => isLocalExample(e.projectId)), g: { ...g, examples: g.examples.filter((e) => !isLocalExample(e.projectId) || canSeeProject(viewer, e.projectId)) } }))
        .filter(({ g, hadLocal }) => !hadLocal || g.examples.length > 0)
        .map(({ g }) => g)
      return { gaps, open: gaps.filter((g) => g.status === "open").length }
    }),

  setScannerGapStatus: publicProcedure.input(z.object({ id: gapId, status: z.enum(["open", "ignored"]) }).strict()).mutation(({ ctx, input }) => {
    const known = listScannerGaps().gaps.find((g) => g.id === input.id)
    if (known && gapHiddenFrom(viewerOf(ctx), known)) throw new TRPCError({ code: "NOT_FOUND", message: "Scanner gap not found" })
    if (!setScannerGapStatus(input.id, input.status)) throw new TRPCError({ code: "NOT_FOUND", message: "Scanner gap not found" })
    return { ok: true as const }
  }),

  scannerGapReport: publicProcedure.input(z.object({ id: gapId }).strict()).query(({ ctx, input }) => {
    const gap = listScannerGaps().gaps.find((g) => g.id === input.id)
    if (!gap || gapHiddenFrom(viewerOf(ctx), gap)) throw new TRPCError({ code: "NOT_FOUND", message: "Scanner gap not found" })
    return { markdown: buildGapReport(gap) }
  }),

  scannerGapsUpstream: publicProcedure.query(() => getUpstreamView()),

  setScannerGapsUpstream: publicProcedure.input(z.object({ enabled: z.boolean() }).strict()).mutation(({ input }) => {
    setUpstreamEnabled(input.enabled)
    return getUpstreamView()
  }),

  /** The owner's explicit click: sends ONE masked example of a pattern to the vendor. */
  sendScannerGapExample: publicProcedure.input(z.object({ id: gapId, exampleIndex: z.number().int().min(0).max(4) }).strict()).mutation(async ({ input }) => {
    const result = await sendScannerGapExample(input.id, input.exampleIndex)
    if (!result.ok) {
      const code = result.error === "not_found" ? "NOT_FOUND" : result.error === "no_endpoint" ? "PRECONDITION_FAILED" : "BAD_GATEWAY"
      throw new TRPCError({ code: code === "BAD_GATEWAY" ? "INTERNAL_SERVER_ERROR" : code, message: result.message ?? result.error })
    }
    return { ok: true as const }
  }),
}
