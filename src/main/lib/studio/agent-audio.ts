/**
 * Студия for agents, the audio half: pure rules for speech, music, sound effects and transcripts. What the tools accept, how a
 * model is described to an agent, which request the model can take, how a transcript becomes a file, and when a call waits for its
 * result. No I/O: studio/agent.ts runs the spend guard, the jobs and the delivery with these.
 */
import { basename } from "node:path"
import {
  STUDIO_LIMITS, STUDIO_AUDIO_INPUT_MIMES, isStudioFree,
  type StudioAudioKind, type StudioGenerateInput, type StudioModel, type StudioTimestamps, type StudioTranscript,
} from "../../../shared/studio"
import { formatTimestamp, toPlainText, toSrt, toVtt, transcriptExcerpt } from "../../../shared/studio-transcript-format"

/** Formats of the file a transcript is delivered as. `md` is the default: readable text, with times when they were asked for. */
export const AGENT_TRANSCRIPT_FORMATS = ["txt", "srt", "vtt", "md"] as const
export type AgentTranscriptFormat = (typeof AGENT_TRANSCRIPT_FORMATS)[number]

/** Speech, sound effects and a transcript of this much audio (or less) are waited for in the tool call; the rest posts a note. */
export const SHORT_TRANSCRIPT_SECONDS = 300
/** The tool result carries this many characters of the transcript; the file has all of it. */
export const AGENT_TRANSCRIPT_RESULT_CHARS = STUDIO_LIMITS.transcriptExcerptChars
/** The chat note carries this many. */
export const AGENT_TRANSCRIPT_NOTE_CHARS = 1000

const AUDIO_EXTENSION_BY_MIME: Record<string, string> = {
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/ogg": "ogg", "audio/opus": "opus",
  "audio/flac": "flac", "audio/x-flac": "flac", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/webm": "webm",
}

/** The file extension of a generated file: the media table first (it knows images and video), then the audio types. */
export function extensionForMime(mime: string, table: Record<string, string>): string {
  const bare = mime.split(";")[0]!.trim().toLowerCase()
  return table[bare] ?? AUDIO_EXTENSION_BY_MIME[bare] ?? "bin"
}

const INPUT_MIME_BY_EXTENSION: Record<string, string> = {
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/opus", flac: "audio/flac",
  webm: "audio/webm", mp4: "video/mp4", mov: "video/quicktime",
}

/** The type of a file given for transcription, by its name; a webm with a picture is video. Null when Studio does not take it. */
export function audioInputMime(name: string, hasVideo: boolean): string | null {
  const extension = basename(name).split(".").pop()?.toLowerCase() ?? ""
  const mime = INPUT_MIME_BY_EXTENSION[extension]
  if (!mime) return null
  const final = mime === "audio/webm" && hasVideo ? "video/webm" : mime
  return STUDIO_AUDIO_INPUT_MIMES.includes(final) ? final : null
}

/** "free (local server)", "$0.015/kchars", or null when the model has no price. */
export function audioPriceText(model: StudioModel): string | null {
  if (isStudioFree(model)) return model.local?.target === "mac" ? "free (this Mac)" : model.local ? "free (local server)" : "free"
  if (!model.price) return null
  const unit = model.price.unit === "kchars" ? "1000 characters" : model.price.unit
  return `$${Number(model.price.usd.toFixed(4))}/${unit}${model.price.unverified ? " (declared by the provider's spec, not confirmed by the owner: a paid call asks the owner first)" : ""}`
}

/** A rough speed line for a local model: how long one item takes, or how fast it works against the audio. */
export function localEtaText(model: StudioModel): string | null {
  const local = model.local
  if (!local) return null
  const rough = (seconds: number): string => (seconds >= 90 ? `about ${Math.round(seconds / 60)} min` : `about ${Math.max(1, Math.round(seconds))} s`)
  if (model.kind === "transcript") {
    if (local.realTimeFactor) return `transcribes at about ${Math.round(local.realTimeFactor * 10) / 10}x real time`
    return local.expectedSeconds ? `${rough(local.expectedSeconds)} per minute of audio` : null
  }
  if (model.kind === "audio" && local.realTimeFactor) return `makes sound at about ${Math.round(local.realTimeFactor * 10) / 10}x real time`
  return local.expectedSeconds ? `${rough(local.expectedSeconds)} per item` : null
}

const VOICES_SHOWN = 40

/** What an agent is told about an audio or transcript model (the shape of the entry studio_models returns). */
export function describeAudioModel(model: StudioModel, id: string): Record<string, unknown> {
  const eta = localEtaText(model)
  return {
    id, label: model.label, kind: model.kind, ...(model.audioKind ? { audioKind: model.audioKind } : {}),
    price: audioPriceText(model), free: isStudioFree(model),
    ...(model.local ? { local: model.local.target === "mac" ? "this Mac" : "Gora server", ...(model.local.lane === "heavy" ? { slow: true } : {}), ...(eta ? { eta } : {}) } : {}),
    ...(model.local && model.local.commercialOk === false ? { personalUseOnly: true } : {}),
    ...(model.voices.length ? {
      voices: model.voices.slice(0, VOICES_SHOWN).map((voice) => `${voice.id}${voice.label && voice.label !== voice.id ? ` (${voice.label})` : ""}${voice.language ? ` [${voice.language}]` : ""}`),
      ...(model.voices.length > VOICES_SHOWN ? { voicesTruncated: model.voices.length - VOICES_SHOWN } : {}),
      // The first voice is the default: a call without voice gets it.
      ...(model.voiceDefault ? { defaultVoice: model.voiceDefault } : {}),
    } : {}),
    ...(model.languages.length ? { languages: model.languages } : {}),
    ...(model.textMax ? { textMax: model.textMax } : {}),
    ...(model.durationMax ? { durationMaxSec: model.durationMax } : {}),
    ...(model.lyrics ? { lyrics: true } : {}),
    ...(model.instrumental ? { instrumental: true } : {}),
    ...(model.instructions ? { instructions: true } : {}),
    ...(model.speed ? { speed: model.speed } : {}),
    ...(model.formats.length ? { formats: model.formats } : {}),
    // Gora converts on the server what the model cannot make itself: the owner still gets the chosen format.
    ...(model.audioKind === "speech" && model.nativeFormats.length && model.formats.some((format) => !model.nativeFormats.includes(format)) ? { formatsConvertedOnServer: model.formats.filter((format) => !model.nativeFormats.includes(format)) } : {}),
    ...(model.kind === "transcript" ? { timestamps: model.timestamps, diarize: model.diarize, ...(model.maxInputSeconds ? { maxInputSeconds: model.maxInputSeconds } : {}) } : {}),
  }
}

export interface SpeechArgs {
  text: string; model?: string; voice?: string; language?: string; speed?: number; instructions?: string; format?: "mp3" | "wav"; saveTo?: string
}
export interface MusicArgs { prompt: string; lyrics?: string; instrumental?: boolean; durationSec?: number; model?: string; saveTo?: string }
export interface SoundArgs { prompt: string; durationSec?: number; model?: string; saveTo?: string }
export interface TranscribeArgs {
  path: string; model?: string; language?: string; timestamps?: StudioTimestamps; format?: AgentTranscriptFormat; saveTo?: string
}

/** One audio call, whatever the tool: what the generic launch path needs. */
export interface AudioCall {
  audioKind: StudioAudioKind
  /** The text of speech, or the description of music and sound. */
  prompt: string
  durationSec: number | null
  /** The fields of the Studio input beyond provider, model, kind, prompt. */
  extra: Partial<StudioGenerateInput>
  saveTo: string | null
}

export function speechCall(args: SpeechArgs): AudioCall {
  return {
    audioKind: "speech", prompt: args.text.trim(), durationSec: null, saveTo: args.saveTo ?? null,
    extra: {
      ...(args.voice ? { voice: args.voice } : {}), ...(args.language ? { language: args.language } : {}), ...(args.speed !== undefined && args.speed !== 1 ? { speed: args.speed } : {}),
      ...(args.instructions ? { instructions: args.instructions } : {}), ...(args.format ? { format: args.format } : {}),
    },
  }
}
export function musicCall(args: MusicArgs): AudioCall {
  return {
    audioKind: "music", prompt: args.prompt.trim(), durationSec: args.durationSec ?? null, saveTo: args.saveTo ?? null,
    extra: { ...(args.lyrics ? { lyrics: args.lyrics } : {}), ...(args.instrumental !== undefined ? { instrumental: args.instrumental } : {}), ...(args.durationSec ? { duration: args.durationSec } : {}) },
  }
}
export function soundCall(args: SoundArgs): AudioCall {
  return { audioKind: "sfx", prompt: args.prompt.trim(), durationSec: args.durationSec ?? null, saveTo: args.saveTo ?? null, extra: args.durationSec ? { duration: args.durationSec } : {} }
}

/** Why this model cannot take this call (a sentence for the agent), or null when it can. */
export function audioCallProblem(model: StudioModel, call: AudioCall, listed: string): string | null {
  if (model.kind !== "audio" || model.audioKind !== call.audioKind) {
    const wanted = call.audioKind === "speech" ? "speech" : call.audioKind === "music" ? "music" : "sound-effect"
    return `${listed} is not a ${wanted} model: call studio_models({kind:"audio", audioKind:"${call.audioKind}"}) for the list.`
  }
  const { extra } = call
  if (call.audioKind === "speech") {
    const max = model.textTotalMax ?? STUDIO_LIMITS.speechTextMax
    if (call.prompt.length > max) return `The text is ${call.prompt.length} characters; ${listed} takes at most ${max}. Split it into parts.`
    if (extra.voice && model.voices.length > 0 && !model.voices.some((voice) => voice.id === extra.voice)) {
      return `${listed} has no voice "${extra.voice}". Its voices: ${model.voices.slice(0, 20).map((voice) => voice.id).join(", ")}${model.voices.length > 20 ? ", …" : ""}.`
    }
    if (extra.speed !== undefined && !model.speed) return `${listed} has no speed control: leave speed out.`
    if (extra.speed !== undefined && model.speed && (extra.speed < model.speed.min || extra.speed > model.speed.max)) return `${listed} takes speed from ${model.speed.min} to ${model.speed.max}.`
    if (extra.instructions && !model.instructions) return `${listed} does not take instructions: leave them out.`
    if (extra.format && model.formats.length > 0 && !model.formats.includes(extra.format)) return `${listed} makes ${model.formats.join(", ")}, not ${extra.format}.`
  } else {
    if (call.prompt.length > STUDIO_LIMITS.promptMax) return `The description is longer than ${STUDIO_LIMITS.promptMax} characters.`
    if (call.audioKind === "music") {
      if (extra.lyrics && !model.lyrics) return `${listed} does not take lyrics: leave them out, or pick a model that does.`
      if (extra.lyrics && extra.instrumental === true) return "Lyrics and instrumental cannot go together: leave one out."
      if (extra.instrumental === true && !model.instrumental) return `${listed} cannot be told to make instrumental music: describe it in the prompt.`
    }
    if (call.durationSec !== null && model.durationMax && call.durationSec > model.durationMax) return `${listed} makes at most ${model.durationMax} seconds in one call.`
    if (call.audioKind === "sfx" && call.durationSec !== null && call.durationSec > STUDIO_LIMITS.sfxDurationMax) return `A sound effect is at most ${STUDIO_LIMITS.sfxDurationMax} seconds.`
  }
  return null
}

/** The timestamps to ask for: what the owner's tool call said, else segments when a subtitle file needs them and the model gives them. */
export function transcriptTimestamps(model: StudioModel, args: Pick<TranscribeArgs, "timestamps" | "format">): { ok: true; timestamps: StudioTimestamps } | { ok: false; error: string } {
  if (args.timestamps && args.timestamps !== "none") {
    if (!model.timestamps.includes(args.timestamps)) {
      return { ok: false, error: `This model gives ${model.timestamps.length ? `${model.timestamps.join(" and ")} times` : "no times"}, not ${args.timestamps}: ask for ${model.timestamps[0] ? `"${model.timestamps[0]}"` : '"none"'}, or pick another model from studio_models.` }
    }
    return { ok: true, timestamps: args.timestamps }
  }
  if (args.timestamps === "none") return { ok: true, timestamps: "none" }
  const wantsTimes = args.format === "srt" || args.format === "vtt"
  return { ok: true, timestamps: wantsTimes && model.timestamps.includes("segments") ? "segments" : "none" }
}

/** The transcript as the file the agent asked for. `md`: paragraphs, with a time at the start of each when times were asked for. */
export function renderTranscriptFile(transcript: StudioTranscript, format: AgentTranscriptFormat, timestamps: StudioTimestamps): string {
  switch (format) {
    case "srt": return toSrt(transcript)
    case "vtt": return toVtt(transcript)
    case "txt": return toPlainText(transcript, { timestamps: false })
    case "md": {
      const withTimes = timestamps !== "none" && transcript.segments.length > 0
      const text = toPlainText(transcript, { timestamps: withTimes })
      const lines = text.split("\n").filter((line) => line.trim())
      const title = transcript.durationSec ? `Transcript (${formatTimestamp(transcript.durationSec, ".").slice(0, 8)}${transcript.language ? `, ${transcript.language}` : ""})` : "Transcript"
      return `# ${title}\n\n${lines.join("\n\n")}\n`
    }
  }
}

export const transcriptFileExtension = (format: AgentTranscriptFormat): string => format

/** The opening of the transcript for the tool result and the note. */
export const transcriptResultText = (transcript: StudioTranscript): { text: string; truncated: boolean } => {
  const text = transcriptExcerpt(transcript, AGENT_TRANSCRIPT_RESULT_CHARS)
  return { text, truncated: transcript.text.trim().length > text.length }
}
export const transcriptNoteText = (transcript: StudioTranscript): string => transcriptExcerpt(transcript, AGENT_TRANSCRIPT_NOTE_CHARS)

/** Whether the tool call waits for the result (true) or returns the job at once and the result is posted as a note (false). */
export function waitsInCall(model: StudioModel, kind: "image" | "video" | "audio" | "transcript", options: { audioKind?: StudioAudioKind | null; audioSeconds?: number | null } = {}): boolean {
  if (kind === "video") return false
  if (model.local?.lane === "heavy") return false
  if (kind === "audio") return options.audioKind !== "music"
  if (kind === "transcript") return options.audioSeconds !== null && options.audioSeconds !== undefined && options.audioSeconds <= SHORT_TRANSCRIPT_SECONDS
  return true
}
