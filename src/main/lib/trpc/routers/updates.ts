import { z } from "zod"
import { publicProcedure, router } from "../index"
import { RELEASE_CHANNELS, RELEASE_PRODUCTS, isValidVersion } from "../../updates/manifest"
import { findLatest, readUpdateChannel, summarizeReleases, writeUpdateChannel } from "../../updates/service"

/**
 * Updates the server offers its clients (desktop apps, the Android app). The
 * answer carries the signed manifest text and its signature; the client
 * verifies them with the key pinned in the app, then downloads the artifact
 * from `/updates/...` (Range, resumable) and checks sha256 and size.
 */
export const updatesRouter = router({
  latest: publicProcedure
    .input(z.object({
      product: z.enum(RELEASE_PRODUCTS),
      channel: z.enum(RELEASE_CHANNELS).optional(),
      currentVersion: z.string().refine(isValidVersion, "invalid version").optional(),
      currentBuild: z.number().int().min(0).optional(),
    }).strict())
    .query(({ input }) => findLatest(input)),
  /** The channel clients follow when they do not ask for one. */
  channel: publicProcedure.query(() => ({ channel: readUpdateChannel(), channels: RELEASE_CHANNELS })),
  setChannel: publicProcedure.input(z.object({ channel: z.enum(RELEASE_CHANNELS) }).strict()).mutation(({ input }) => {
    writeUpdateChannel(input.channel)
    return { channel: input.channel }
  }),
  /** Every release this server holds (read-only admin view). */
  list: publicProcedure.query(() => summarizeReleases()),
})
