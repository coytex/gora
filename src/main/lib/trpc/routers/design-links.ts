/**
 * `design.links`: the «Связи» layer: screen → request → table (src/shared/design-links.ts, src/main/lib/design/links.ts). A plain read
 * like `design.get`: it works with the structure switch off (the requests are then simply not judged) and writes nothing.
 */
import { z } from "zod"
import { buildLinks } from "../../design/links"
import { loadScan } from "../../design/profile-store"
import { readDesignModel } from "../../design/store"
import { buildMapFor, buildStructureView } from "../../structure/view"
import { publicProcedure, router } from "../index"
import { projectId, projectOf, storeError } from "./design-shared"

export const designLinksRouter = router({
  /** The links of the project's main copy: screens, requests, tables, the edges between them and the holes. No file text. */
  links: publicProcedure.input(z.object({ projectId }).strict()).query(async ({ ctx, input }) => {
    const project = projectOf(ctx, input.projectId)
    try {
      const loaded = await readDesignModel(project.path)
      const view = buildStructureView(input.projectId)
      return buildLinks(loaded, { view, map: view.enabled ? buildMapFor(input.projectId) : null, scan: loadScan(input.projectId) })
    } catch (error) {
      return storeError(error)
    }
  }),
})
