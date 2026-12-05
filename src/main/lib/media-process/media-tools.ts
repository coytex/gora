/**
 * The media_* agent tools (toolset «media-process»): what each one accepts and how it runs. Paths are confined to the chat
 * (its project, working folder and scratch folder; private files refused) for inputs AND outputs; see ./ffmpeg.ts for the rules
 * of the processes themselves. Every function returns a result object and never throws.
 */
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, extname, join } from "node:path"
import { z } from "zod"
import type { ChatFiles } from "../chat-files/service"
import {
  AUDIO_EXTENSIONS, audioArgs, concatArgs, concatListLine, convertArgs, describeSummary, execRunner, extensionOf, frameAtArgs, framesEveryArgs, FRAMES_MAX,
  hasControlChars, IMAGE_EXTENSIONS, MEDIA_DIMENSION_MAX, MEDIA_OUTPUT_MAX_BYTES, MEDIA_PROBE_TIMEOUT_MS, MEDIA_TIMEOUT_MS, MediaError, OUTPUT_EXTENSIONS, parseTime,
  probeArgs, summarizeProbe, trimArgs, VIDEO_EXTENSIONS, withMediaSlot,
  type MediaBinary, type MediaRunner,
} from "./ffmpeg"

/** Media inputs may be big (a video): far above the 200 MB of files handed to the owner. */
const INPUT_MAX_BYTES = 4 * 1024 * 1024 * 1024

/** One tool call may keep ffmpeg busy this long in all (a frames loop is many runs). */
export const MEDIA_CALL_BUDGET_MS = 20 * 60_000
const INPUT_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, "gif"])

/** True when the start of the file is plain text: playlists (HLS, ffconcat, SDP ...) are text, real media is not. */
function looksLikeText(file: string): boolean {
  let fd: number | null = null
  try {
    fd = openSync(file, "r")
    const buffer = Buffer.alloc(512)
    const read = readSync(fd, buffer, 0, buffer.length, 0)
    if (read === 0) return false
    for (let i = 0; i < read; i += 1) {
      const byte = buffer[i]!
      if (byte === 0 || byte > 0x7e || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d)) return false
    }
    return true
  } catch {
    return false
  } finally {
    if (fd !== null) try { closeSync(fd) } catch { /* nothing to close */ }
  }
}

const path = z.string().min(1).max(4096)
const time = z.union([z.number().min(0), z.string().min(1).max(20)])

export const mediaInfoShape = { path: path.describe("Image, video or audio file of this chat (absolute, or relative to the project)") }
export const mediaConvertShape = {
  input: path, output: path.describe("Where to write; the format follows the extension (png jpg webp gif mp4 mov mkv webm mp3 wav m4a ogg flac …)"),
  width: z.number().int().min(1).max(MEDIA_DIMENSION_MAX).optional().describe("Target width; with only one of width/height the other keeps the proportions"),
  height: z.number().int().min(1).max(MEDIA_DIMENSION_MAX).optional(),
  crop: z.object({ x: z.number().int().min(0).max(65536), y: z.number().int().min(0).max(65536), w: z.number().int().min(1).max(MEDIA_DIMENSION_MAX), h: z.number().int().min(1).max(MEDIA_DIMENSION_MAX) }).optional().describe("Crop box in source pixels, applied before resizing"),
  quality: z.number().min(1).max(100).optional().describe("1 smallest .. 100 best"),
  fps: z.number().min(1).max(120).optional().describe("Frames per second of a video output"),
  overwrite: z.boolean().optional().describe("Replace the output file if it exists (default: refuse)"),
}
export const mediaTrimShape = {
  input: path, output: path,
  start: time.describe("Start: seconds (12.5) or 00:01:02.5"), end: time.describe("End, same format"),
  overwrite: z.boolean().optional(),
}
export const mediaFramesShape = {
  input: path, outputDir: path.describe("Folder for the frames (frame-0001.png, …); created if needed"),
  everySeconds: z.number().min(0.04).max(3600).optional().describe("One frame every N seconds"),
  at: z.array(z.number().min(0)).min(1).max(FRAMES_MAX).optional().describe("Or: frames at these times in seconds"),
  max: z.number().int().min(1).max(FRAMES_MAX).optional().describe(`At most this many frames (default 20, up to ${FRAMES_MAX})`),
  overwrite: z.boolean().optional(),
}
export const mediaConcatShape = {
  inputs: z.array(path).min(2).max(50).describe("Files in order; they should share codec and size, otherwise pass reencode"),
  output: path,
  reencode: z.boolean().optional().describe("Re-encode instead of copying streams (slower; needed when the files differ)"),
  overwrite: z.boolean().optional(),
}
export const mediaAudioShape = {
  input: path, output: path,
  audio: path.optional().describe("An audio file to put under the video (replaces its sound)"),
  mute: z.boolean().optional().describe("Remove the sound"),
  volume: z.number().min(0).max(10).optional().describe("Volume factor: 0.5 half, 2 double"),
  overwrite: z.boolean().optional(),
}

export const MEDIA_TOOL_DESCRIPTIONS = {
  media_info: "Facts about an image/video/audio file of this chat: container, duration, size, codecs, resolution, frame rate, channels (ffprobe).",
  media_convert: "Convert, resize, crop or recompress an image, video or audio file (ffmpeg). The format follows the output extension. Free; runs on the server; never overwrites unless overwrite:true. Show a picture result with show_image.",
  media_trim: "Cut a video or audio file between start and end (ffmpeg, re-encoded so the cut is exact). Free.",
  media_frames: "Extract still frames from a video as PNG files: one every N seconds (everySeconds) or at given times (at). Free. Show them with show_image.",
  media_concat: "Join several video or audio files into one, in order (ffmpeg). Free.",
  media_audio: "Change the sound of a video: remove it (mute), replace it with an audio file (audio) or change the volume (volume). Free.",
} as const

export interface MediaToolsDeps {
  files: Pick<ChatFiles, "locate" | "locateOutput" | "ensureScratchDir">
  run?: MediaRunner
}

export type MediaResult = { ok: true; [key: string]: unknown } | { ok: false; error: string }

const fail = (error: unknown): MediaResult => ({ ok: false, error: error instanceof Error ? error.message : String(error) })

export function createMediaTools(deps: MediaToolsDeps) {
  const rawRun = deps.run ?? execRunner

  /**
   * The ffmpeg runs of ONE tool call: a global slot (at most two processes in the server), the call's total time budget and the
   * caller's stop signal. The budget is shared by every run of the call (a frames loop is many of them).
   */
  function runner(signal?: AbortSignal) {
    const deadline = Date.now() + MEDIA_CALL_BUDGET_MS
    return (binary: MediaBinary, args: string[], timeoutMs: number) =>
      withMediaSlot(() => {
        const left = deadline - Date.now()
        if (left <= 0) throw new MediaError("this call used up its time budget (20 minutes of processing) and was stopped")
        return rawRun(binary, args, { timeoutMs: Math.min(timeoutMs, left), ...(signal ? { signal } : {}) })
      }, signal)
  }
  type Run = ReturnType<typeof runner>

  function input(chatId: string, value: string): { ok: true; real: string } | { ok: false; error: string } {
    const found = deps.files.locate(chatId, value, { maxBytes: INPUT_MAX_BYTES })
    if (!found.ok) return { ok: false, error: `${value}: ${found.message}` }
    if (hasControlChars(found.real)) return { ok: false, error: `${value}: the file name has control characters` }
    if (!INPUT_EXTENSIONS.has(extensionOf(found.real))) return { ok: false, error: `${value}: not an image, video or audio file (by its extension)` }
    // A text file named .mp4 would be read by ffmpeg as a playlist (HLS, ffconcat ...) that can name other files or addresses.
    if (looksLikeText(found.real)) return { ok: false, error: `${value}: this is a text file, not media` }
    return { ok: true, real: found.real }
  }

  /** A confined output path with its extension checked and the «no overwrite» rule applied; its folder is created. */
  function output(chatId: string, value: string, overwrite: boolean | undefined, sources: string[] = []): { ok: true; path: string } | { ok: false; error: string } {
    const located = deps.files.locateOutput(chatId, value)
    if (!located.ok) return { ok: false, error: `${value}: ${located.message}` }
    if (hasControlChars(located.path)) return { ok: false, error: `${value}: the file name has control characters` }
    if (!OUTPUT_EXTENSIONS.has(extensionOf(located.path))) return { ok: false, error: `${value}: the output must be a media file (${[...OUTPUT_EXTENSIONS].join(", ")})` }
    if (sources.includes(located.path)) return { ok: false, error: `${value}: the output is the same file as an input` }
    if (existsSync(located.path)) {
      if (!overwrite) return { ok: false, error: `${value} already exists: pass overwrite:true to replace it, or choose another name` }
      if (!statSync(located.path).isFile()) return { ok: false, error: `${value} is not a file` }
    }
    try { mkdirSync(dirname(located.path), { recursive: true }) } catch (error) { return { ok: false, error: `${value}: ${error instanceof Error ? error.message : String(error)}` } }
    return { ok: true, path: located.path }
  }

  /** Runs ffmpeg into a temporary name beside the output and moves it into place only on success. */
  async function produce(run: Run, target: string, build: (tmp: string) => string[]): Promise<{ bytes: number }> {
    const ext = extname(target)
    const tmp = join(dirname(target), `.${basename(target, ext)}.gora-${process.pid}-${Date.now().toString(36)}${ext}`)
    try {
      await run("ffmpeg", build(tmp), MEDIA_TIMEOUT_MS)
      const size = existsSync(tmp) ? statSync(tmp).size : 0
      if (size === 0) throw new MediaError("ffmpeg produced no output")
      if (size >= MEDIA_OUTPUT_MAX_BYTES) throw new MediaError("the result would be over 2 GB: nothing was kept")
      renameSync(tmp, target)
      return { bytes: size }
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  const done = (target: string, bytes: number, what: string): MediaResult => ({
    ok: true, output: target, bytes, summary: `${what}: ${target} (${Math.round(bytes / 1024)} KB)`,
    ...(OUTPUT_EXTENSIONS.has(extensionOf(target)) && ["png", "jpg", "jpeg", "webp", "gif"].includes(extensionOf(target)) ? { hint: "Show it to the owner with show_image." } : {}),
  })

  return {
    async info(chatId: string, args: { path: string }, signal?: AbortSignal): Promise<MediaResult> {
      const run = runner(signal)
      try {
        const source = input(chatId, args.path)
        if (!source.ok) return source
        const { stdout } = await run("ffprobe", probeArgs(source.real), MEDIA_PROBE_TIMEOUT_MS)
        const summary = summarizeProbe(stdout)
        return { ok: true, path: source.real, ...summary, summary: describeSummary(summary) }
      } catch (error) { return fail(error) }
    },

    async convert(chatId: string, args: z.infer<z.ZodObject<typeof mediaConvertShape>>, signal?: AbortSignal): Promise<MediaResult> {
      const run = runner(signal)
      try {
        const source = input(chatId, args.input)
        if (!source.ok) return source
        const target = output(chatId, args.output, args.overwrite, [source.real])
        if (!target.ok) return target
        const { bytes } = await produce(run, target.path, (tmp) => convertArgs(source.real, tmp, args, true))
        return done(target.path, bytes, "Converted")
      } catch (error) { return fail(error) }
    },

    async trim(chatId: string, args: z.infer<z.ZodObject<typeof mediaTrimShape>>, signal?: AbortSignal): Promise<MediaResult> {
      const run = runner(signal)
      try {
        const start = parseTime(args.start)
        const end = parseTime(args.end)
        if (start === null || end === null) return { ok: false, error: "start and end must be seconds (12.5) or 00:01:02.5" }
        if (end <= start) return { ok: false, error: "end must be after start" }
        const source = input(chatId, args.input)
        if (!source.ok) return source
        const target = output(chatId, args.output, args.overwrite, [source.real])
        if (!target.ok) return target
        const { bytes } = await produce(run, target.path, (tmp) => trimArgs(source.real, tmp, start, end, true))
        return done(target.path, bytes, `Cut ${start}–${end} s`)
      } catch (error) { return fail(error) }
    },

    async frames(chatId: string, args: z.infer<z.ZodObject<typeof mediaFramesShape>>, signal?: AbortSignal): Promise<MediaResult> {
      const run = runner(signal)
      try {
        if (args.everySeconds === undefined && !args.at) return { ok: false, error: "Pass everySeconds or at." }
        const source = input(chatId, args.input)
        if (!source.ok) return source
        const max = Math.min(args.max ?? 20, FRAMES_MAX)
        // The folder is checked as the place of a would-be file in it, so the same confinement applies.
        const probe = deps.files.locateOutput(chatId, join(args.outputDir, "frame-0001.png"))
        if (!probe.ok) return { ok: false, error: `${args.outputDir}: ${probe.message}` }
        const dir = dirname(probe.path)
        // A frame-0001.png that is a link to another file would move the whole folder to that file's place.
        if (basename(probe.path) !== "frame-0001.png") return { ok: false, error: `${args.outputDir}/frame-0001.png is a link: remove it or choose another folder` }
        if (existsSync(dir) && !statSync(dir).isDirectory()) return { ok: false, error: `${args.outputDir} is not a folder` }
        const isFrame = (name: string) => /^frame-\d{4}\.png$/.test(name)
        if (!args.overwrite && existsSync(dir) && readdirSync(dir).some(isFrame)) {
          return { ok: false, error: `${args.outputDir} already holds frames: pass overwrite:true or choose another folder` }
        }
        mkdirSync(dir, { recursive: true })
        // ffmpeg writes into a fresh folder of its own; the frames are then moved into place by name. A link the agent left
        // under a frame name is replaced by the move, never followed by ffmpeg.
        const work = mkdtempSync(join(dir, ".frames-"))
        try {
          if (args.at) {
            for (const [index, at] of args.at.slice(0, max).entries()) {
              await run("ffmpeg", frameAtArgs(source.real, join(work, `frame-${String(index + 1).padStart(4, "0")}.png`), at, true), MEDIA_TIMEOUT_MS)
            }
          } else {
            await run("ffmpeg", framesEveryArgs(source.real, join(work, "frame-%04d.png"), args.everySeconds!, max, true), MEDIA_TIMEOUT_MS)
          }
          for (const name of readdirSync(work).filter(isFrame).sort().slice(0, max)) {
            const target = join(dir, name)
            let taken = false
            try { lstatSync(target); taken = true } catch { /* free */ }
            if (taken && !args.overwrite) continue
            renameSync(join(work, name), target)
          }
        } finally {
          rmSync(work, { recursive: true, force: true })
        }
        const files = readdirSync(dir).filter((name) => /^frame-\d{4}\.png$/.test(name)).sort().slice(0, max).map((name) => join(dir, name))
        if (files.length === 0) return { ok: false, error: "ffmpeg produced no frames (is the time inside the video?)" }
        return { ok: true, outputDir: dir, files, summary: `${files.length} frames in ${dir}`, hint: "Show them to the owner with show_image." }
      } catch (error) { return fail(error) }
    },

    async concat(chatId: string, args: z.infer<z.ZodObject<typeof mediaConcatShape>>, signal?: AbortSignal): Promise<MediaResult> {
      const run = runner(signal)
      try {
        const sources: string[] = []
        for (const value of args.inputs) {
          const source = input(chatId, value)
          if (!source.ok) return source
          sources.push(source.real)
        }
        const target = output(chatId, args.output, args.overwrite, sources)
        if (!target.ok) return target
        const list = join(deps.files.ensureScratchDir(chatId), `concat-${process.pid}-${Date.now().toString(36)}.txt`)
        writeFileSync(list, `${sources.map(concatListLine).join("\n")}\n`)
        try {
          const { bytes } = await produce(run, target.path, (tmp) => concatArgs(list, tmp, !!args.reencode, true))
          return done(target.path, bytes, `Joined ${sources.length} files`)
        } finally {
          rmSync(list, { force: true })
        }
      } catch (error) { return fail(error) }
    },

    async audio(chatId: string, args: z.infer<z.ZodObject<typeof mediaAudioShape>>, signal?: AbortSignal): Promise<MediaResult> {
      const run = runner(signal)
      try {
        if (args.mute && args.audio) return { ok: false, error: "Pass either mute or audio, not both." }
        if (!args.mute && !args.audio && args.volume === undefined) return { ok: false, error: "Pass audio, mute or volume." }
        const source = input(chatId, args.input)
        if (!source.ok) return source
        let soundtrack: string | undefined
        if (args.audio) {
          const sound = input(chatId, args.audio)
          if (!sound.ok) return sound
          soundtrack = sound.real
        }
        const target = output(chatId, args.output, args.overwrite, [source.real, ...(soundtrack ? [soundtrack] : [])])
        if (!target.ok) return target
        const { bytes } = await produce(run, target.path, (tmp) => audioArgs(source.real, tmp, { audio: soundtrack, mute: args.mute, volume: args.volume }, true))
        return done(target.path, bytes, args.mute ? "Sound removed" : args.audio ? "Sound replaced" : "Volume changed")
      } catch (error) { return fail(error) }
    },
  }
}

export type MediaTools = ReturnType<typeof createMediaTools>
