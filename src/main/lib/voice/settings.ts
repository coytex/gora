/**
 * Voice settings of the profile (Settings → Голос): engines, voice and speed (the
 * «Словарь» is `./vocabulary.ts`). One JSON row in the profile database, so every client
 * of the server (desktop, phone) reads the same settings. Keys live in the
 * encrypted provider-credential store, never here.
 */
import type Database from "better-sqlite3"
import { z } from "zod"

export const ASR_ENGINES = ["auto", "openai", "elevenlabs", "deepgram", "groq", "local"] as const
export const TTS_ENGINES = ["auto", "elevenlabs", "yandex", "openai", "local", "emotive"] as const
export type AsrEngine = Exclude<(typeof ASR_ENGINES)[number], "auto">
export type TtsEngine = Exclude<(typeof TTS_ENGINES)[number], "auto">

const url = z.string().trim().max(500).regex(/^https?:\/\//, "URL must start with http(s)://")

export const voiceSettingsSchema = z.object({
  asrEngine: z.enum(ASR_ENGINES).default("auto"),
  ttsEngine: z.enum(TTS_ENGINES).default("auto"),
  /** Engine-specific voice id (OpenAI «coral», Yandex «alena», an ElevenLabs voice id, a Piper voice). */
  voice: z.string().trim().max(120).nullable().default(null),
  speed: z.number().min(0.5).max(2).default(1),
  /** OpenAI gpt-4o-mini-tts style instructions. */
  ttsInstructions: z.string().max(1000).nullable().default(null),
  /** ElevenLabs model: flash (low latency) or multilingual v2 (best quality). */
  elevenLabsModel: z.enum(["eleven_flash_v2_5", "eleven_multilingual_v2", "eleven_turbo_v2_5"]).default("eleven_flash_v2_5"),
  /** Self-hosted OpenAI-compatible speech server (speaches / faster-whisper / Piper). */
  localUrl: url.nullable().default(null),
  localAsrModel: z.string().trim().max(200).nullable().default(null),
  localTtsModel: z.string().trim().max(200).nullable().default(null),
  /** Expressive TTS sidecar («Живой голос», OmniVoice). Defaults to the deployment's gora-omnivoice. */
  emotiveUrl: url.nullable().default(null),
}).strict()

export type VoiceSettings = z.infer<typeof voiceSettingsSchema>
export const voiceSettingsPatchSchema = voiceSettingsSchema.partial()

// The `voice_settings` table is created by migration 0054 (one row, id 'default').

export function defaultVoiceSettings(): VoiceSettings {
  return voiceSettingsSchema.parse({})
}

/**
 * The self-hosted speech server the deployment provides (GORA_VOICE_LOCAL_URL,
 * …_ASR_MODEL, …_TTS_MODEL) unless the owner set their own in Settings.
 */
export function withDeploymentDefaults(settings: VoiceSettings, env: NodeJS.ProcessEnv = process.env): VoiceSettings {
  const localUrl = settings.localUrl ?? (env.GORA_VOICE_LOCAL_URL?.match(/^https?:\/\//) ? env.GORA_VOICE_LOCAL_URL : null)
  const envEmotive = env.GORA_VOICE_EMOTIVE_URL?.match(/^https?:\/\//) ? env.GORA_VOICE_EMOTIVE_URL : null
  return {
    ...settings,
    localUrl,
    localAsrModel: settings.localAsrModel ?? env.GORA_VOICE_ASR_MODEL ?? null,
    localTtsModel: settings.localTtsModel ?? env.GORA_VOICE_TTS_MODEL ?? null,
    // The expressive sidecar ships with the deployment; default to it when the local server is set.
    emotiveUrl: settings.emotiveUrl ?? envEmotive ?? (localUrl ? "http://gora-omnivoice:8000" : null),
    voice: settings.voice ?? (settings.ttsEngine === "local" || settings.ttsEngine === "auto" ? env.GORA_VOICE_TTS_VOICE ?? null : null),
  }
}

export function readVoiceSettings(sqlite: Database.Database): VoiceSettings {
  const row = sqlite.prepare("SELECT settings FROM voice_settings WHERE id = 'default'").get() as { settings: string } | undefined
  if (!row) return defaultVoiceSettings()
  try {
    // Unknown/invalid stored keys fall back to defaults instead of breaking voice.
    const stored = JSON.parse(row.settings) as Record<string, unknown>
    const known = Object.fromEntries(Object.entries(stored).filter(([key]) => key in voiceSettingsSchema.shape))
    const parsed = voiceSettingsSchema.safeParse(known)
    return parsed.success ? parsed.data : defaultVoiceSettings()
  } catch {
    return defaultVoiceSettings()
  }
}

export function updateVoiceSettings(sqlite: Database.Database, patch: z.infer<typeof voiceSettingsPatchSchema>, now = Date.now()): VoiceSettings {
  const current = readVoiceSettings(sqlite)
  const next = voiceSettingsSchema.parse({ ...current, ...patch })
  sqlite
    .prepare("INSERT INTO voice_settings (id, settings, updated_at) VALUES ('default', ?, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at")
    .run(JSON.stringify(next), now)
  return next
}
