/**
 * `design.canvasLinkChecks` and `design.canvasLinksSync`: the links and the backend binding of the canvas
 * (src/shared/design-canvas/links.ts, src/main/lib/design/canvas-bind.ts). The check is a plain read; the sync writes the screen files
 * and is owner-only like every design decision.
 */
import { z } from "zod"
import { checkCanvasLinks, syncCanvasScreens } from "../../design/canvas-bind"
import { buildStructureView } from "../../structure/view"
import { publicProcedure, router } from "../index"
import { ownerProcedure, projectId, projectOf, storeError } from "./design-shared"

export const designCanvasLinksRouter = router({
  /** Findings (a transition to nothing, an unknown request, a read without states ...) and the proposals of `bind_suggest`; nothing is written. */
  canvasLinkChecks: publicProcedure.input(z.object({ projectId }).strict()).query(async ({ ctx, input }) => {
    const project = projectOf(ctx, input.projectId)
    try {
      const view = buildStructureView(input.projectId)
      const known = view.enabled && (view.items.length > 0 || view.plan.exists || view.code.hasSnapshot)
      return await checkCanvasLinks(project.path, known ? view.items.filter((i) => i.kind === "endpoint").map((i) => i.key) : null)
    } catch (error) {
      return storeError(error)
    }
  }),

  /** Owner only: puts the canvas's transitions, bindings and states into the screen files and drafts the journeys of the flows. */
  canvasLinksSync: ownerProcedure.input(z.object({ projectId }).strict()).mutation(async ({ ctx, input }) => {
    const project = projectOf(ctx, input.projectId)
    try {
      return await syncCanvasScreens(project.path)
    } catch (error) {
      return storeError(error)
    }
  }),
})
