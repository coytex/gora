import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { getSqlite } from "../../db"
import { lessonLanguageOf, lessonTargets, listLessonLanguages, openLesson, readLesson } from "../../voice/english-lesson"

const openInput = z.object({ language: z.string().max(8).optional(), subChatId: z.string().max(64).optional(), log: z.boolean().optional() }).optional()

function open(input: z.infer<typeof openInput>) {
  try {
    const opened = openLesson(getSqlite(), { language: input?.language, subChatId: input?.subChatId, log: input?.log })
    return { chatId: opened.chatId, subChatId: opened.subChatId, name: opened.name, language: opened.language, created: opened.created, newSession: opened.newSession, state: opened.state }
  } catch (error) {
    throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) })
  }
}

function state(subChatId: string) {
  const sqlite = getSqlite()
  const lesson = readLesson(sqlite, subChatId)
  return lesson ? { ...lesson, language: lessonLanguageOf(lesson).code, ...lessonTargets(sqlite, subChatId) } : null
}

/**
 * Language lessons: `languages` lists what can be taught (the phone's
 * picker, with the owner's lesson chat per language); `open` returns the
 * lesson's own hub sub-chat («English», «Deutsch», … — created on first use);
 * `state` reads the language, level, plan, tries and the current/previous
 * phrase to repeat.
 */
export const languageLessonRouter = router({
  languages: publicProcedure.query(() => ({ languages: listLessonLanguages(getSqlite()) })),
  open: publicProcedure.input(openInput).mutation(({ input }) => open(input)),
  state: publicProcedure.input(z.object({ subChatId: z.string().max(64) })).query(({ input }) => state(input.subChatId)),
})

/** The English-only API from before languages (`open` without a language is English). */
export const englishLessonRouter = router({
  open: publicProcedure.input(openInput).mutation(({ input }) => open({ ...input, language: input?.language ?? "en" })),
  state: publicProcedure.input(z.object({ subChatId: z.string().max(64) })).query(({ input }) => state(input.subChatId)),
})
