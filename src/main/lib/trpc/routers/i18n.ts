import { z } from "zod"
import { LOCALES } from "../../../../shared/i18n"
import { publicProcedure, router } from "../index"
import { ownerUiLocale, setOwnerLocale } from "../../i18n"

/** The owner's interface language, used by the server for errors and notifications (src/main/lib/i18n.ts). */
export const i18nRouter = router({
  getLocale: publicProcedure.query(() => ({ locale: ownerUiLocale() })),
  setLocale: publicProcedure.input(z.object({ locale: z.enum(LOCALES) })).mutation(({ input }) => {
    setOwnerLocale(input.locale)
    return { locale: input.locale }
  }),
})
