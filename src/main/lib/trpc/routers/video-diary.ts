import { router, publicProcedure } from "../index"
import { saveVideoDiary, videoDiaryInput } from "../../life/video-diary"

export const videoDiaryRouter = router({
  save: publicProcedure.input(videoDiaryInput).mutation(({ input }) => saveVideoDiary(input)),
})
