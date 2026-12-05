/**
 * The hub turn's language-practice block: coaching rules when the phone's
 * «Произношение / English» toggle is on or the turn is in a lesson sub-chat
 * (in the lesson's language), the phone-level analysis of the utterance (by the
 * `pronunciationId` /voice/transcribe returned), the lesson's state and the
 * owner's recurring errors.
 */
import type Database from "better-sqlite3"
import type { DeviceContext } from "../../../shared/device-context"
import { lessonLanguageOf, lessonRules, lessonStateBlock, lessonTargets, readLesson } from "./english-lesson"
import { lessonLanguage, lessonTag, type LessonLanguage } from "../../../shared/lesson-languages"
import { pronunciationDigest } from "./pronunciation"
import { deferAttempt, progressDigest, readPronunciationLog, recallAttempt, takeLateAttempt, type RememberedAttempt } from "./pronunciation-log"

/** The coaching rules for practice in a language (English for the phone's «English» toggle). */
export function practiceRules(lang: LessonLanguage): string {
  const tag = (word: string, slow = false) => { const t = lessonTag(lang.code, slow); return `${t.open}${word}${t.close}` }
  const sample = lang.pairs.split(",")[0]!.trim()
  const word = sample.split(/\s+[—-]\s+/)[0]!
  return [
    // i18n-ignore: prompt for the AI model
    `## Практика: ${lang.name.toLowerCase()} язык (режим «Произношение»)`,
    // i18n-ignore: prompt for the AI model
    "Пользователь тренирует произношение голосом. Блок «Разбор произношения» — объективный анализ распознавателя фонем: что реально прозвучало (IPA) и насколько это близко к фразе.",
    // i18n-ignore: prompt for the AI model
    "- Опирайся только на разбор. Текст распознавания для попыток ненадёжен и нормализует акцент — не делай по нему выводов о произношении.",
    // i18n-ignore: prompt for the AI model
    "- Никогда не называй оценки, баллы, проценты и числа прогресса — ни вслух, ни в тексте: они уже на карточке телефона. Говори по сути: «звук получился», «язык снова за зубами».",
    // i18n-ignore: prompt for the AI model
    "- За ход — одна короткая конкретная поправка (самая важная ошибка: звук, что прозвучало вместо него, как поставить язык/губы/голос) и одна инструкция.",
    // i18n-ignore: prompt for the AI model
    "- Реплика без попытки (по-русски, вопрос, разговор) — просто ответь на неё. Не упоминай оценку и не объясняй, что что-то «не считается».",
    // i18n-ignore: prompt for the AI model
    "- Попытка оказалась по прошлой фразе — не спорь и не указывай на это: разбери её и спокойно предложи текущую фразу ещё раз.",
    // i18n-ignore: prompt for the AI model
    `- «Как правильно?», «покажи», «не понимаю» → дай образец голосом: слово медленно ${tag(word, true)}, затем в обычном темпе ${tag(word)}, затем минимальная пара ${tag(sample)}, и одна короткая русская подсказка. Описание языка без образца не помогает.`,
    // i18n-ignore: prompt for the AI model
    `- Слова на изучаемом языке в речи всегда оборачивай в ${lessonTag(lang.code).open}…${lessonTag(lang.code).close} (медленно — ${lessonTag(lang.code, true).open}…${lessonTag(lang.code).close}): их озвучит голос носителя, остальное — русский голос. Русские слова в эти теги не клади.`,
    // i18n-ignore: prompt for the AI model
    `- Фразу для повтора пиши в конце в теге <repeat>…</repeat> (только на изучаемом языке, 1–6 слов, без тегов внутри). Телефон озвучит её и оценит следующую попытку именно против неё. Новую фразу давай, только когда текущая получилась или отложена.`,
    // i18n-ignore: prompt for the AI model
    `- В каждом ответе должна быть речь: никогда не отвечай только тегами или только вызовом инструмента.`,
    // i18n-ignore: prompt for the AI model
    `- Хорошо получилось — одно короткое слово похвалы и следующий шаг. Минимальные пары: ${lang.pairs}.`,
    // i18n-ignore: prompt for the AI model
    "- Блок <display> на уроке не нужен: карточка с разбором уже на экране.",
  ].join("\n")
}
export const ENGLISH_PRACTICE_RULES = practiceRules(lessonLanguage("en")!)

function attemptBlock(attempt: RememberedAttempt): string {
  if (attempt.pending) {
    // i18n-ignore: prompt for the AI model
    return `## Реплика пользователя\nРазбор произношения ещё считается — он появится на карточке телефона и в следующем ходе. Сейчас коротко отреагируй на сказанное (без оценки и без разбора звуков) и попроси повторить или продолжай.${attempt.transcript ? `\nРаспознано: «${attempt.transcript}»` : ""}`
  }
  const decision = attempt.decision
  if (decision?.kind === "conversation" || !attempt.result) {
    // i18n-ignore: prompt for the AI model
    const said = decision?.reason === "russian" ? "по-русски" : decision?.reason === "question" ? "вопрос" : "не попытка повторить фразу"
    // i18n-ignore: prompt for the AI model
    return `## Реплика пользователя\nЭто разговор (${said}), а не попытка: ответь по сути, без оценки и без упоминания оценки.${attempt.transcript ? `\nСказано: «${attempt.transcript}»` : ""}`
  }
  // i18n-ignore: prompt for the AI model
  const lines = ["## Разбор произношения этой попытки"]
  // The turn went out with the free pass's text («Бед»); the language pass heard it better.
  if (attempt.heardFirst && attempt.transcript && attempt.heardFirst.trim() !== attempt.transcript.trim()) {
    // i18n-ignore: prompt for the AI model
    lines.push(`В сообщении — первое распознавание «${attempt.heardFirst}»; точнее распознано «${attempt.transcript}». Опирайся на второе и на разбор.`)
  }
  // i18n-ignore: prompt for the AI model
  if (decision?.against === "previous") lines.push(`Пользователь повторил прошлую фразу «${attempt.result.reference}», а не текущую «${attempt.target ?? "—"}». Разбери её и снова предложи текущую — без спора.`)
  // i18n-ignore: prompt for the AI model
  else if (attempt.result.referenceSource === "heard") lines.push(`Распознано: «${attempt.transcript}»`)
  lines.push(pronunciationDigest(attempt.result))
  return lines.join("\n")
}

export function pronunciationTurnBlock(
  context: DeviceContext | null | undefined,
  sqlite: () => Database.Database,
  subChatId?: string | null,
): string {
  const p = context?.pronunciation
  let db: Database.Database | null = null
  try {
    db = sqlite()
  } catch {
    // no database: no lesson, no progress
  }
  const lesson = db && subChatId ? readLesson(db, subChatId) : null
  const practice = Boolean(p?.practice || lesson)
  if (!practice && !p?.id) return ""
  const parts: string[] = []
  const lang = lessonLanguageOf(lesson)
  if (practice) parts.push(practiceRules(lang))
  if (lesson && db) {
    parts.push(lessonRules(lang))
    parts.push(lessonStateBlock(lesson, lessonTargets(db, lesson.subChatId)))
  }
  const late = subChatId ? takeLateAttempt(subChatId, p?.id) : null
  // i18n-ignore: prompt for the AI model
  if (late && !late.pending) parts.push(`## Разбор прошлой попытки (пришёл после ответа)\n${attemptBlock(late).replace(/^## [^\n]*\n/, "")}`)
  const attempt = p?.id ? recallAttempt(p.id) : null
  if (attempt?.pending && subChatId && p?.id) deferAttempt(subChatId, p.id)
  if (attempt) parts.push(attemptBlock(attempt))
  // i18n-ignore: prompt for the AI model
  else if (p?.id) parts.push("## Разбор произношения этой фразы\nРазбор не найден (устарел или сервер перезапускался) — попроси повторить фразу.")
  if (practice && db) {
    try {
      const progress = progressDigest(readPronunciationLog(db))
      // i18n-ignore: prompt for the AI model
      if (progress) parts.push(`## Прогресс произношения\n${progress}`)
    } catch {
      // no progress block
    }
  }
  return parts.join("\n\n")
}
