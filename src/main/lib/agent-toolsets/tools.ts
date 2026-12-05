/**
 * The agent tools of the toolsets «studio-image», «studio-video», «studio-audio», «studio-transcribe» and «media-process»: ONE definition, spread into every engine
 * the way `send_file` is (the Claude in-process MCP server, the ACP and OpenAI-compatible tool maps, the main chat's hub tools).
 * A tool exists in a session only while the owner's policy says its set is on there (`decideGora`): evaluated on every turn.
 *
 * The heavy parts (Студия, ffmpeg) load on the first call, so building a turn's tool list stays cheap.
 */
import { z } from "zod"
import { STUDIO_LIMITS } from "../../../shared/studio"
import {
  MEDIA_TOOL_DESCRIPTIONS, mediaAudioShape, mediaConcatShape, mediaConvertShape, mediaFramesShape, mediaInfoShape, mediaTrimShape,
} from "../media-process/media-tools"
import { getAgentToolsets, toolsetSessionOf } from "./instance"
import { agentToolsetAllowList } from "../gora-agents/tools"
import type { AgentToolsetId } from "../../../shared/agent-toolsets"
import type { AgentToolsets } from "./policy"
import {
  STUDIO_PROVIDER_ADD_DESCRIPTION, STUDIO_PROVIDER_LIST_DESCRIPTION, STUDIO_PROVIDER_REMOVE_DESCRIPTION, STUDIO_PROVIDER_TEST_DESCRIPTION, STUDIO_PROVIDER_UPDATE_DESCRIPTION,
  studioProviderAddShape, studioProviderListShape, studioProviderRemoveShape, studioProviderTestShape
} from "../studio/agent-providers"

export interface AgentToolSpec {
  name: string
  description: string
  shape: z.ZodRawShape
  /** `signal` fires when the turn or the tool call is stopped. */
  run: (args: unknown, signal?: AbortSignal) => Promise<Record<string, unknown>>
}

export interface AgentToolContext {
  chatId: string
  subChatId?: string | null
  /** Left out: looked up from the chat. */
  hub?: boolean
  projectPath?: string | null
}

const prompt = z.string().min(1).max(STUDIO_LIMITS.promptMax)
const inputPaths = z.array(z.string().min(1).max(4096)).max(STUDIO_LIMITS.inputImagesMax).optional()
  .describe("Reference pictures (an edit, or the first frame of a video): files of this chat's project or working folder; PNG, JPEG or WebP, up to 20 MB each")
const saveTo = z.string().min(1).max(4096).optional()
  .describe("Where to save, relative to the working folder (a file name, or a folder when it ends with /). Default generated/studio/<date>-<slug>-<n>.<ext>")
const model = z.string().min(1).max(260).optional().describe(`"provider:model id" as studio_models lists it; omitted: the owner's default model for this kind`)

const textMax = STUDIO_LIMITS.speechTextMax
const durationSec = (max: number) => z.number().int().min(1).max(max).optional()

export const studioModelsShape = {
  kind: z.enum(["image", "video", "audio", "transcript"]).describe("Which kind of models to list: image, video, audio (speech, music, sound effects) or transcript (speech to text)"),
  audioKind: z.enum(["speech", "music", "sfx"]).optional().describe("With kind audio: only speech, music or sound-effect models"),
}
export const generateImageShape = {
  prompt, model,
  aspectRatio: z.string().max(12).optional().describe('e.g. "16:9"; must be one the model offers'),
  resolution: z.string().max(16).optional().describe('e.g. "2K"; must be one the model offers'),
  count: z.number().int().min(1).max(STUDIO_LIMITS.countMax).optional().describe("How many pictures (default 1; the price scales)"),
  inputPaths, saveTo,
}
export const generateVideoShape = {
  prompt, model,
  duration: z.number().int().min(1).max(STUDIO_LIMITS.durationMax).optional().describe("Seconds; must be one the model offers. Without it the price is unknown and the owner is asked to approve"),
  aspectRatio: z.string().max(12).optional(), resolution: z.string().max(16).optional(),
  audio: z.boolean().optional().describe("With sound, when the model can"),
  inputPaths, saveTo,
}
export const generateSpeechShape = {
  text: z.string().min(1).max(textMax).describe(`The words to speak (up to ${textMax} characters; long text is split and joined by Gora)`),
  model,
  voice: z.string().max(200).optional().describe("A voice id from the model's voices in studio_models (defaultVoice is used when this is left out; a model with no voice list needs none). Voice ids are model-specific: never reuse one from another model"),
  language: z.string().max(16).optional().describe('e.g. "ru" or "en"; must be one the model speaks'),
  speed: z.number().min(0.5).max(2).optional().describe("Speaking speed, 1 is normal; only where the model has a speed range in studio_models, otherwise leave it out"),
  instructions: z.string().max(STUDIO_LIMITS.instructionsMax).optional().describe('How to say it ("calm, slow"); only models whose studio_models entry has instructions: true'),
  format: z.enum(["mp3", "wav"]).optional().describe("The file format (default mp3); Gora converts it on the server when the model cannot make it"),
  saveTo,
}
export const generateMusicShape = {
  prompt: z.string().min(1).max(STUDIO_LIMITS.promptMax).describe("What the music is like: genre, mood, instruments, tempo"),
  lyrics: z.string().max(STUDIO_LIMITS.lyricsMax).optional().describe("Words to sing; only models that take lyrics"),
  instrumental: z.boolean().optional().describe("No singing, when the model can be told so"),
  durationSec: durationSec(STUDIO_LIMITS.audioDurationMax).describe(`Length in seconds (up to ${STUDIO_LIMITS.audioDurationMax}). Without it a priced model's cost is unknown and the owner is asked to approve`),
  model, saveTo,
}
export const generateSoundShape = {
  prompt: z.string().min(1).max(STUDIO_LIMITS.promptMax).describe('The sound: "rain on a tin roof", "door slam"'),
  durationSec: durationSec(STUDIO_LIMITS.sfxDurationMax).describe(`Length in seconds (up to ${STUDIO_LIMITS.sfxDurationMax}). Without it a priced model's cost is unknown and the owner is asked to approve`),
  model, saveTo,
}
export const transcribeAudioShape = {
  path: z.string().min(1).max(4096).describe("An audio or video file of this chat's project or working folder (mp3, wav, m4a, aac, ogg, opus, flac, webm, mp4, mov)"),
  model,
  language: z.string().max(16).optional().describe('The spoken language, e.g. "ru"; automatic when left out'),
  timestamps: z.enum(["none", "segments", "words"]).optional().describe("Times in the transcript; only what the model gives (studio_models says). Default: segments for srt and vtt, else none"),
  format: z.enum(["txt", "srt", "vtt", "md"]).optional().describe("The file written next to the audio (default md); the text itself is in the result"),
  saveTo,
}
export const studioJobShape = {
  id: z.string().min(1).max(100).describe("jobId of a generation of this chat, or the requestId of an approval request"),
  waitSeconds: z.number().int().min(0).max(120).optional().describe("Wait up to this long for it to end (default: do not wait)"),
}

// i18n-ignore: tool descriptions are sent to the AI model
const STUDIO_MODELS_DESCRIPTION = "List the image, video, audio (speech, music, sound effects) or transcript models the owner connected in Gora (Студия), with price, what each accepts (voices, languages, lengths, times) and the owner's default for that kind. Models that run on the owner's own server or Mac are free but slow: the list says so. Pass a model id from here to the generate_* and transcribe_audio tools as model."
// i18n-ignore: tool descriptions are sent to the AI model
const GENERATE_IMAGE_DESCRIPTION = "Generate (or edit, with inputPaths) a picture with the owner's connected image models. COSTS MONEY: a cheap call runs at once and returns the files; a dearer one is raised as an approval card the owner answers in this chat (the tool result says so: then wait, do not poll). Agents together have a monthly limit. Returns files:[{path, markdown}]: the pictures are saved in the project; paste the markdown into your reply to show them."
// i18n-ignore: tool descriptions are sent to the AI model
const GENERATE_VIDEO_DESCRIPTION = "Generate a video with the owner's connected video models (text-to-video, or image-to-video with inputPaths). COSTS MONEY and takes minutes: it returns at once; the video is saved in the project and posted in this chat when ready. A dearer or unpriced call needs the owner's approval card first. Do not wait or poll."
// i18n-ignore: tool descriptions are sent to the AI model
const GENERATE_SPEECH_DESCRIPTION = "Turn text into speech (a voice-over, a reading) with the owner's connected text-to-speech models. A free local model runs without asking; a paid one may need the owner's approval card in this chat (the tool result says so: then wait, do not poll). A short text returns the saved file; a slow local model returns at once and the file is posted in this chat when ready. Each model has its own voices, speed range and instructions: read them from studio_models first (voices, defaultVoice, speed, instructions); a field that entry does not list is not supported and must be left out. Returns files:[{path, markdown}]: paste the markdown into your reply so the owner can play it."
// i18n-ignore: tool descriptions are sent to the AI model
const GENERATE_MUSIC_DESCRIPTION = "Make music from a description (and lyrics, where the model sings) with the owner's connected music models. Usually COSTS MONEY and takes minutes: it returns at once; the track is saved in the project and posted in this chat when ready. A dearer or unpriced call needs the owner's approval card first. Do not wait or poll."
// i18n-ignore: tool descriptions are sent to the AI model
const GENERATE_SOUND_DESCRIPTION = "Make a short sound effect (up to 30 s) from a description with the owner's connected sound models. May cost money (the owner approves a dearer call with a card in this chat). Returns files:[{path, markdown}]: paste the markdown into your reply so the owner can play it."
// i18n-ignore: tool descriptions are sent to the AI model
const TRANSCRIBE_AUDIO_DESCRIPTION = "Turn speech in an audio or video file of this project into text (a meeting, a voice note, an interview). A local model on the owner's server is free; a cloud one costs per minute and a long file may need the owner's approval card. A short recording returns the text itself (the first 4000 characters, with the path of the full transcript file); a long one, or a slow local model, returns at once and the transcript is posted in this chat when ready. Do not wait or poll."
// i18n-ignore: tool descriptions are sent to the AI model
const STUDIO_JOB_DESCRIPTION = "Status and result of a generation started by this chat (jobId from a generate_* or transcribe_audio call, or a requestId). Results are posted in the chat by themselves: use this only when you need the file paths now."

/** The guide lines appended to the agents' prompt for the sets that are on, like the Blender guide. */
export function agentToolsetGuide(on: { studioImage: boolean; studioVideo: boolean; studioAudio?: boolean; studioTranscribe?: boolean; studioProviders?: boolean; media: boolean }): string {
  const lines: string[] = []
  if (on.studioImage || on.studioVideo) {
    // i18n-ignore: text sent to the AI model
    lines.push("# Generation (Gora Студия)")
    lines.push("You can make " + [on.studioImage && "pictures (generate_image)", on.studioVideo && "videos (generate_video)"].filter(Boolean).join(" and ") + " with the owner's own models; it costs the owner money, except on a free local model. Ask for a generation only when the owner wants one or the task clearly needs it, write a precise prompt, pick the model from studio_models (or leave model out for the owner's default) and keep count at 1 unless more are wanted. Results are saved in the project (generated/studio) and shown by pasting the returned markdown. When the tool says the owner must approve, say so in your reply and wait: never repeat the call.")
  }
  if (on.studioAudio || on.studioTranscribe) {
    // i18n-ignore: text sent to the AI model
    lines.push("# Audio (Gora Студия)")
    lines.push([
      on.studioAudio && "You can make speech (generate_speech), music (generate_music) and sound effects (generate_sound).",
      on.studioTranscribe && "You can turn the speech of an audio or video file into text (transcribe_audio).",
      "Models on the owner's own server or Mac are free but slow on CPU (an image takes minutes, speech and transcription run at a few times real time): the tools then return at once and the result is posted in the chat; do not wait or poll. Cloud models cost the owner money, so ask for one only when the task needs it; pick the model and voice from studio_models. Deliver audio by pasting the returned markdown so the owner can play it; use the returned transcript text to answer, and point to the saved file for the rest.",
    ].filter(Boolean).join(" "))
  }
  if (on.studioProviders) {
    // i18n-ignore: text sent to the AI model
    lines.push("# New Студия providers")
    // i18n-ignore: text sent to the AI model
    lines.push("When the owner wants a generation service Студия does not have (Together, Fireworks, Groq, a niche video API...), you can propose it yourself: studio_provider_add takes a declarative spec (the service's base URL, how it is authorised, the request and answer shapes, models and prices from its documentation). Read the service's API documentation first and check the spec with dryRun:true. The owner then answers a card in this chat and types the API key himself: you never see or set keys, and nothing is sent before he allows it. Wait for his answer, do not repeat the call; afterwards test it with studio_provider_test and fix the spec with studio_provider_update. Declared prices stay unconfirmed until the owner confirms them, so paid calls through the provider ask him each time. Never put a key, token or secret into a spec.")
  }
  // i18n-ignore: text sent to the AI model
  if (on.media) {
    lines.push("# Media processing (ffmpeg)")
    lines.push("media_info, media_convert, media_trim, media_frames, media_concat and media_audio work on image, video and audio files of this project, for free, on the server. Outputs go into the project and are never overwritten without overwrite:true. Look at results with show_image.")
  }
  return lines.join("\n\n")
}

export interface AgentToolDeps {
  toolsets: () => AgentToolsets
  session: (chatId: string) => { hub: boolean; projectPath: string | null }
  studio: () => Promise<import("../studio/agent").StudioAgent>
  media: () => Promise<import("../media-process/media-tools").MediaTools>
  /** The agent behind the studio_provider_* tools (left out: the one wired to the running process). */
  providers?: () => Promise<import("../studio/agent-providers").StudioProviderAgent>
}

const defaultDeps: AgentToolDeps = {
  toolsets: getAgentToolsets,
  session: toolsetSessionOf,
  studio: async () => (await import("./studio-wiring")).getStudioAgent(),
  providers: async () => (await import("./studio-wiring")).getStudioProviderAgent(),
  media: async () => {
    const [{ createMediaTools }, { getChatFiles }] = await Promise.all([import("../media-process/media-tools"), import("../chat-files")])
    return createMediaTools({ files: getChatFiles() })
  },
}

function parsed<S extends z.ZodRawShape>(shape: S, args: unknown): { ok: true; data: z.infer<z.ZodObject<S>> } | { ok: false; error: string } {
  const result = z.object(shape).safeParse(args ?? {})
  if (result.success) return { ok: true, data: result.data }
  return { ok: false, error: result.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ") }
}

/** Which sets are on for a session. */
export function toolsetsOnFor(ctx: AgentToolContext, deps: Pick<AgentToolDeps, "toolsets" | "session"> = defaultDeps): { studioImage: boolean; studioVideo: boolean; studioAudio: boolean; studioTranscribe: boolean; studioProviders: boolean; media: boolean } {
  const session = ctx.hub !== undefined ? { hub: ctx.hub, projectPath: ctx.projectPath ?? null } : deps.session(ctx.chatId)
  const toolsets = deps.toolsets()
  // A system agent's own list narrows the owner's policy (never widens it).
  const allow = ctx.hub === undefined ? agentToolsetAllowList(ctx.chatId) : null
  const decide = (id: AgentToolsetId) => (!allow || allow.has(id)) && toolsets.decideGora(id, session)
  return {
    studioImage: decide("studio-image"),
    studioVideo: decide("studio-video"),
    studioAudio: decide("studio-audio"),
    studioTranscribe: decide("studio-transcribe"),
    studioProviders: decide("studio-providers"),
    media: decide("media-process"),
  }
}

/** The tools of the sets that are on in this session; an empty list when none is. Never throws. */
export function agentToolSpecs(ctx: AgentToolContext, deps: AgentToolDeps = defaultDeps): AgentToolSpec[] {
  let on: ReturnType<typeof toolsetsOnFor>
  try {
    on = toolsetsOnFor(ctx, deps)
  } catch {
    return []
  }
  const specs: AgentToolSpec[] = []
  const target = { chatId: ctx.chatId, subChatId: ctx.subChatId ?? null }
  type SetKey = keyof ReturnType<typeof toolsetsOnFor>
  /** The owner's policy at the moment the tool RUNS: a tool list built earlier (a long turn, a reused provider) does not outlive the switch. */
  const stillOn = (keys: SetKey[]): boolean => {
    try {
      const now = toolsetsOnFor(ctx, deps)
      return keys.some((key) => now[key])
    } catch {
      return false
    }
  }
  // i18n-ignore: text sent to the AI model
  const turnedOff = (what: string): Record<string, unknown> => ({ ok: false, error: `${what} was turned off by the owner (Settings → Инструменты агентов); this tool is no longer available.` })
  const studioTool = <S extends z.ZodRawShape>(name: string, description: string, keys: SetKey[], shape: S, call: (agent: import("../studio/agent").StudioAgent, data: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<Record<string, unknown>>): AgentToolSpec => ({
    name, description, shape,
    run: async (args, signal) => {
      if (!stillOn(keys)) return turnedOff("Generation")
      const input = parsed(shape, args)
      if (!input.ok) return { ok: false, error: input.error }
      try { return await call(await deps.studio(), input.data, signal) } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
    },
  })
  const anyStudio = on.studioImage || on.studioVideo || on.studioAudio || on.studioTranscribe
  const KIND_SET: Record<"image" | "video" | "audio" | "transcript", SetKey> = { image: "studioImage", video: "studioVideo", audio: "studioAudio", transcript: "studioTranscribe" }
  if (anyStudio) {
    specs.push(studioTool("studio_models", STUDIO_MODELS_DESCRIPTION, ["studioImage", "studioVideo", "studioAudio", "studioTranscribe"], studioModelsShape, (agent, data) => {
      if (!stillOn([KIND_SET[data.kind]])) return Promise.resolve({ ok: false, error: `${data.kind} generation is turned off for this chat.` })
      return agent.models(data)
    }))
  }
  if (on.studioImage) specs.push(studioTool("generate_image", GENERATE_IMAGE_DESCRIPTION, ["studioImage"], generateImageShape, (agent, data, signal) => agent.generateImage(target, data, signal)))
  if (on.studioVideo) specs.push(studioTool("generate_video", GENERATE_VIDEO_DESCRIPTION, ["studioVideo"], generateVideoShape, (agent, data, signal) => agent.generateVideo(target, data, signal)))
  if (on.studioAudio) {
    specs.push(
      studioTool("generate_speech", GENERATE_SPEECH_DESCRIPTION, ["studioAudio"], generateSpeechShape, (agent, data, signal) => agent.generateSpeech(target, data, signal)),
      studioTool("generate_music", GENERATE_MUSIC_DESCRIPTION, ["studioAudio"], generateMusicShape, (agent, data, signal) => agent.generateMusic(target, data, signal)),
      studioTool("generate_sound", GENERATE_SOUND_DESCRIPTION, ["studioAudio"], generateSoundShape, (agent, data, signal) => agent.generateSound(target, data, signal)),
    )
  }
  if (on.studioTranscribe) specs.push(studioTool("transcribe_audio", TRANSCRIBE_AUDIO_DESCRIPTION, ["studioTranscribe"], transcribeAudioShape, (agent, data, signal) => agent.transcribeAudio(target, data, signal)))
  if (anyStudio) specs.push(studioTool("studio_job", STUDIO_JOB_DESCRIPTION, ["studioImage", "studioVideo", "studioAudio", "studioTranscribe"], studioJobShape, (agent, data, signal) => agent.job(target, data, signal)))
  if (on.studioProviders) {
    const providerTool = <S extends z.ZodRawShape>(name: string, description: string, shape: S, call: (agent: import("../studio/agent-providers").StudioProviderAgent, data: z.infer<z.ZodObject<S>>) => Promise<Record<string, unknown>>): AgentToolSpec => ({
      name, description, shape,
      run: async (args) => {
        // i18n-ignore: text sent to the AI model
        if (!stillOn(["studioProviders"])) return turnedOff("Adding Студия providers")
        const input = parsed(shape, args)
        if (!input.ok) return { ok: false, error: input.error }
        try { return await call(await (deps.providers ?? defaultDeps.providers!)(), input.data) } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    })
    specs.push(
      providerTool("studio_provider_list", STUDIO_PROVIDER_LIST_DESCRIPTION, studioProviderListShape, (agent, data) => agent.list(target, data)),
      providerTool("studio_provider_add", STUDIO_PROVIDER_ADD_DESCRIPTION, studioProviderAddShape, (agent, data) => agent.add(target, data)),
      providerTool("studio_provider_update", STUDIO_PROVIDER_UPDATE_DESCRIPTION, studioProviderAddShape, (agent, data) => agent.update(target, data)),
      providerTool("studio_provider_test", STUDIO_PROVIDER_TEST_DESCRIPTION, studioProviderTestShape, (agent, data) => agent.test(target, data)),
      providerTool("studio_provider_remove", STUDIO_PROVIDER_REMOVE_DESCRIPTION, studioProviderRemoveShape, (agent, data) => agent.remove(target, data)),
    )
  }
  if (on.media) {
    const mediaTool = <S extends z.ZodRawShape>(name: keyof typeof MEDIA_TOOL_DESCRIPTIONS, shape: S, call: (tools: import("../media-process/media-tools").MediaTools, data: z.infer<z.ZodObject<S>>, signal?: AbortSignal) => Promise<Record<string, unknown>>): AgentToolSpec => ({
      name, description: MEDIA_TOOL_DESCRIPTIONS[name], shape,
      run: async (args, signal) => {
        if (!stillOn(["media"])) return turnedOff("Media processing")
        const input = parsed(shape, args)
        if (!input.ok) return { ok: false, error: input.error }
        try { return await call(await deps.media(), input.data, signal) } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
      },
    })
    specs.push(
      mediaTool("media_info", mediaInfoShape, (tools, data, signal) => tools.info(ctx.chatId, data, signal)),
      mediaTool("media_convert", mediaConvertShape, (tools, data, signal) => tools.convert(ctx.chatId, data, signal)),
      mediaTool("media_trim", mediaTrimShape, (tools, data, signal) => tools.trim(ctx.chatId, data, signal)),
      mediaTool("media_frames", mediaFramesShape, (tools, data, signal) => tools.frames(ctx.chatId, data, signal)),
      mediaTool("media_concat", mediaConcatShape, (tools, data, signal) => tools.concat(ctx.chatId, data, signal)),
      mediaTool("media_audio", mediaAudioShape, (tools, data, signal) => tools.audio(ctx.chatId, data, signal)),
    )
  }
  return specs
}

/** The guide for the sets that are on in this session (empty when none). */
export function agentToolsetGuideFor(ctx: AgentToolContext, deps: Pick<AgentToolDeps, "toolsets" | "session"> = defaultDeps): string {
  try { return agentToolsetGuide(toolsetsOnFor(ctx, deps)) } catch { return "" }
}
