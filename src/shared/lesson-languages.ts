/**
 * Languages the voice lessons teach (the phone's picker, the server's ASR,
 * TTS and pronunciation scoring). Speech in the language is tagged
 * `<lang de>…</lang>` (`<lang de slow>` for a slow model) — English keeps its
 * short `<en>…</en>` — and spoken by that language's Piper voice; everything
 * else is the owner's usual (Russian) voice.
 *
 * `espeak` is the espeak-ng voice the phoneme sidecar phonemizes with (the
 * wav2vec2 espeak model is multilingual); `phonemes: false` would mean ASR-only
 * word scoring.
 */

import { translateRu } from "./i18n/default-translate"
import type { Translate } from "./i18n"

export type LessonVoice = { id: string; gender: "female" | "male" }

export type LessonLanguage = {
  /** ISO 639-1, also the ASR language and the `<lang xx>` tag. */
  code: string
  /** Russian name for the model prompts: «Немецкий». The picker label is `lessonLanguageLabel`. */
  name: string
  /** The language's own name — the lesson sub-chat's title: «Deutsch». */
  native: string
  /** espeak-ng voice for expected phones (null: no phoneme scoring). */
  espeak: string | null
  phonemes: boolean
  voices: LessonVoice[]
  /** Contrasts Russian speakers mix up, for the lesson plan. */
  focus: string
  /** Minimal pairs to drill them. */
  pairs: string
}

export const LESSON_LANGUAGES: LessonLanguage[] = [
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "en", name: "Английский", native: "English", espeak: "en-us", phonemes: true,
    voices: [{ id: "en_US-lessac-medium", gender: "female" }, { id: "en_US-ryan-medium", gender: "male" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "th (θ ð), æ, w — v, краткие/долгие гласные (ɪ — iː), английский r, h без «х», оглушение в конце слова",
    pairs: "think — sink, very — wery, bad — bed, live — leave, then — zen",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "de", name: "Немецкий", native: "Deutsch", espeak: "de", phonemes: true,
    voices: [{ id: "de_DE-thorsten-medium", gender: "male" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "ü (y), ö (ø), ich-Laut (ç) и ach-Laut (x), h в начале слога, долгие/краткие гласные, глухой твёрдый приступ",
    pairs: "Küche — Kuchen, schön — schon, ich — ach, Hüte — Hütte, Staat — Stadt",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "es", name: "Испанский", native: "Español", espeak: "es", phonemes: true,
    voices: [{ id: "es_ES-davefx-medium", gender: "male" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "одноударное r и раскатистое rr, мягкие b/d/g между гласными (β ð ɣ), ñ (ɲ), j (x), чистые гласные без редукции",
    pairs: "pero — perro, caro — carro, cada — casa, año — ano",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "fr", name: "Французский", native: "Français", espeak: "fr-fr", phonemes: true,
    voices: [{ id: "fr_FR-siwis-medium", gender: "female" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "носовые гласные (ɑ̃ ɔ̃ ɛ̃), u (y) — ou (u), картавое r (ʁ), e беглое, ударение на последний слог",
    pairs: "vu — vous, bon — beau, vin — vent, deux — deuil",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "it", name: "Итальянский", native: "Italiano", espeak: "it", phonemes: true,
    voices: [{ id: "it_IT-paola-medium", gender: "female" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "двойные согласные (fatto — fato), открытые/закрытые e и o, gli (ʎ), gn (ɲ), r с вибрацией, гласные без редукции",
    pairs: "fato — fatto, caro — carro, pala — palla, nono — nonno",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "pt", name: "Португальский", native: "Português", espeak: "pt-br", phonemes: true,
    voices: [{ id: "pt_BR-faber-medium", gender: "male" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "носовые гласные (ão, em), lh (ʎ), nh (ɲ), r в начале слова (x/h), t/d перед i (tʃ dʒ)",
    pairs: "pão — pau, avô — avó, caro — carro",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "pl", name: "Польский", native: "Polski", espeak: "pl", phonemes: true,
    voices: [{ id: "pl_PL-gosia-medium", gender: "female" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "ś ć ź — sz cz ż, носовые ą ę, y (ɨ), ударение на предпоследний слог",
    pairs: "kasza — Kasia, czas — ciasto, prosię — proszę",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "tr", name: "Турецкий", native: "Türkçe", espeak: "tr", phonemes: true,
    voices: [{ id: "tr_TR-dfki-medium", gender: "male" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "ı (ɯ), ö (ø), ü (y), ğ удлиняет гласный, гармония гласных",
    pairs: "kız — kuz, öl — ol, gül — gul",
  },
  {
    // i18n-ignore: the Russian name goes into prompts to the model (the picker uses lessonLanguageLabel)
    code: "nl", name: "Нидерландский", native: "Nederlands", espeak: "nl", phonemes: true,
    voices: [{ id: "nl_NL-mls-medium", gender: "male" }],
    // i18n-ignore: sound contrasts go into the lesson prompt for the model
    focus: "g (ɣ/x), ui (œy), eu (øː), ij (ɛi), долгие/краткие гласные",
    pairs: "man — maan, bus — buis, pet — peut",
  },
]

export const DEFAULT_LESSON_LANGUAGE = "en"

export function lessonLanguage(code: string | null | undefined): LessonLanguage | null {
  if (!code) return null
  const c = code.trim().toLowerCase().split(/[-_]/)[0]
  return LESSON_LANGUAGES.find((l) => l.code === c) ?? null
}

/** The language's voice matching the owner's voice gender (its first voice otherwise). */
export function lessonVoice(code: string, gender: "female" | "male" = "female"): string | null {
  const lang = lessonLanguage(code)
  if (!lang?.voices.length) return null
  return (lang.voices.find((v) => v.gender === gender) ?? lang.voices[0]!).id
}

/** The opening tag for speech in a language: `<en>`, `<lang de>`; `slow` for the slowed model. */
export function lessonTag(code: string, slow = false): { open: string; close: string } {
  if (code === "en") return { open: slow ? "<en slow>" : "<en>", close: "</en>" }
  return { open: `<lang ${code}${slow ? " slow" : ""}>`, close: "</lang>" }
}

/** The language name for a picker, in the interface language: «Немецкий» / "German". */
export function lessonLanguageLabel(code: string, t: Translate = translateRu): string {
  const language = lessonLanguage(code)
  return language ? t(`shared.lessonLanguages.${language.code}`) : code
}
