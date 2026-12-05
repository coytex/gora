/**
 * Media processing for agents: ffprobe / ffmpeg on the machine the server runs on. Free (no provider), so no spend guard.
 * Rules: ffmpeg and ffprobe are started with execFile and an ARGUMENT ARRAY, never through a shell; every input and every
 * output path was confined to the chat's folders by the caller (chat-files `locate` / `locateOutput`) before it gets here; an
 * output is written to a temporary name and moved into place only when ffmpeg succeeded; nothing is overwritten unless asked;
 * the output may not exceed 2 GB (`-fs` and a check afterwards); every run has a timeout.
 */
import { execFile } from "node:child_process"
import { extname } from "node:path"

export const MEDIA_OUTPUT_MAX_BYTES = 2 * 1024 * 1024 * 1024
export const MEDIA_TIMEOUT_MS = 15 * 60_000
export const MEDIA_PROBE_TIMEOUT_MS = 30_000
export const FRAMES_MAX = 100

export const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"])
export const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "mkv", "webm"])
export const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "aac", "ogg", "opus", "flac"])
/** What an agent may create: media containers only. */
export const OUTPUT_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, "gif"])

export const extensionOf = (path: string): string => extname(path).slice(1).toLowerCase()

export class MediaError extends Error {}

export type MediaBinary = "ffmpeg" | "ffprobe"
export interface MediaRunOptions { timeoutMs: number; signal?: AbortSignal }
/** Runs a binary with an argument array; rejects with a MediaError carrying the tail of stderr. Injected in tests. */
export type MediaRunner = (binary: MediaBinary, args: string[], options: MediaRunOptions) => Promise<{ stdout: string; stderr: string }>

const tail = (text: string, max = 600): string => {
  const flat = text.trim()
  return flat.length > max ? `…${flat.slice(-max)}` : flat
}

export const execRunner: MediaRunner = (binary, args, options) =>
  new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new MediaError("stopped before it started"))
    // The output is always the last argument: ffmpeg's thread cap goes right before it.
    const argv = binary === "ffmpeg" && args.length > 0 ? [...args.slice(0, -1), "-threads", String(MEDIA_THREADS), args[args.length - 1]!] : args
    execFile(binary, argv, { timeout: options.timeoutMs, maxBuffer: 16 * 1024 * 1024, killSignal: "SIGKILL", windowsHide: true, ...(options.signal ? { signal: options.signal } : {}) }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout: String(stdout), stderr: String(stderr) })
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") return reject(new MediaError(`${binary} is not installed on this machine`))
      if ((error as { name?: string }).name === "AbortError" || options.signal?.aborted) return reject(new MediaError(`${binary} was stopped`))
      if ((error as { killed?: boolean }).killed) return reject(new MediaError(`${binary} did not finish in ${Math.round(options.timeoutMs / 1000)} s and was stopped`))
      reject(new MediaError(`${binary} failed: ${tail(String(stderr)) || error.message}`))
    })
  })

/** At most this many ffmpeg/ffprobe processes run at once in the whole server (the box is shared with the models). */
export const MEDIA_CONCURRENCY = 2
const slotQueue: Array<() => void> = []
let slotsBusy = 0

/** Runs `work` once one of the slots is free; a stopped caller leaves the queue. */
export async function withMediaSlot<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (slotsBusy < MEDIA_CONCURRENCY) {
    slotsBusy += 1
  } else {
    // A finished job hands its slot straight to the next waiter (slotsBusy stays as it is).
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new MediaError("stopped while waiting for a free slot"))
      const turn = () => { signal?.removeEventListener("abort", onAbort); resolve() }
      const onAbort = () => {
        const at = slotQueue.indexOf(turn)
        if (at >= 0) slotQueue.splice(at, 1)
        reject(new MediaError("stopped while waiting for a free slot"))
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      slotQueue.push(turn)
    })
  }
  try {
    return await work()
  } finally {
    const next = slotQueue.shift()
    if (next) next()
    else slotsBusy -= 1
  }
}

// ---------------------------------------------------------------------------------------------------------
// Pure argument builders
// ---------------------------------------------------------------------------------------------------------

/** Seconds from 12, "12.5", "1:02" or "01:02:03.5"; null when it is none of those. */
export function parseTime(value: number | string): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null
  const text = value.trim()
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text)
  const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(text)
  if (!match) return null
  const seconds = Number(match[3])
  if (Number(match[2]) > 59 || seconds >= 60) return null
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + seconds
}

/** Encoder options for the output's container; quality is 1 (small) to 100 (best). */
export function encodeArgs(ext: string, quality?: number): string[] {
  const q = quality === undefined ? null : Math.min(100, Math.max(1, Math.round(quality)))
  if (ext === "jpg" || ext === "jpeg") return ["-q:v", String(q === null ? 3 : Math.round(31 - (q / 100) * 29))]
  if (ext === "webp") return ["-quality", String(q ?? 85)]
  if (ext === "mp4" || ext === "mov" || ext === "mkv") return ["-c:v", "libx264", "-crf", String(q === null ? 23 : Math.round(35 - (q / 100) * 17)), "-pix_fmt", "yuv420p", "-c:a", "aac"]
  if (ext === "webm") return ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(q === null ? 32 : Math.round(45 - (q / 100) * 20)), "-c:a", "libopus"]
  if (ext === "mp3") return ["-q:a", String(q === null ? 2 : Math.round(9 - (q / 100) * 9))]
  return []
}

const BASE = ["-hide_banner", "-nostdin", "-loglevel", "error"]
/** Inputs may only be files (or a pipe): no http(s), tcp, rtp ... even when a playlist inside a file names one. */
export const PROTOCOLS = ["-protocol_whitelist", "file,pipe"]
const inp = (path: string): string[] => [...PROTOCOLS, "-i", path]
/** CPU threads one ffmpeg may use (the machine is shared with model containers). */
export const MEDIA_THREADS = 2
/** The size an agent may ask a picture to have: per side, and for a crop box. */
export const MEDIA_DIMENSION_MAX = 8192
const FRAMES_MAX_BYTES = 256 * 1024 * 1024
const guardArgs = (overwrite: boolean): string[] => [overwrite ? "-y" : "-n"]
/** `-fs` is an OUTPUT option: ffmpeg refuses it before `-i`, so it goes right before the output path. */
export const sizeLimit = (bytes: number = MEDIA_OUTPUT_MAX_BYTES): string[] => ["-fs", String(bytes)]

export interface ConvertOptions { width?: number; height?: number; crop?: { x: number; y: number; w: number; h: number }; quality?: number; fps?: number }

export function convertArgs(input: string, output: string, options: ConvertOptions, overwrite: boolean): string[] {
  const ext = extensionOf(output)
  const filters: string[] = []
  if (options.crop) filters.push(`crop=${options.crop.w}:${options.crop.h}:${options.crop.x}:${options.crop.y}`)
  if (options.fps && !AUDIO_EXTENSIONS.has(ext) && !IMAGE_EXTENSIONS.has(ext)) filters.push(`fps=${options.fps}`)
  if (options.width || options.height) filters.push(`scale=${options.width ?? -2}:${options.height ?? -2}`)
  const picture = IMAGE_EXTENSIONS.has(ext)
  return [
    ...BASE, ...guardArgs(overwrite), ...inp(input),
    ...(filters.length && !AUDIO_EXTENSIONS.has(ext) ? ["-vf", filters.join(",")] : []),
    ...(picture ? ["-frames:v", "1"] : []),
    ...encodeArgs(ext, options.quality),
    ...sizeLimit(), output,
  ]
}

export function trimArgs(input: string, output: string, start: number, end: number, overwrite: boolean): string[] {
  // Output-side seeking decodes up to the cut: frame-accurate, at the price of speed.
  return [...BASE, ...guardArgs(overwrite), ...inp(input), "-ss", String(start), "-to", String(end), ...encodeArgs(extensionOf(output)), ...sizeLimit(), output]
}

export function framesEveryArgs(input: string, outputPattern: string, everySeconds: number, max: number, overwrite: boolean): string[] {
  return [...BASE, overwrite ? "-y" : "-n", ...inp(input), "-vf", `fps=1/${everySeconds}`, "-frames:v", String(max), ...sizeLimit(FRAMES_MAX_BYTES), outputPattern]
}

export function frameAtArgs(input: string, output: string, at: number, overwrite: boolean): string[] {
  return [...BASE, overwrite ? "-y" : "-n", "-ss", String(at), ...inp(input), "-frames:v", "1", ...sizeLimit(FRAMES_MAX_BYTES), output]
}

export function concatArgs(listFile: string, output: string, reencode: boolean, overwrite: boolean): string[] {
  return [...BASE, ...guardArgs(overwrite), "-f", "concat", "-safe", "0", ...inp(listFile), ...(reencode ? encodeArgs(extensionOf(output)) : ["-c", "copy"]), ...sizeLimit(), output]
}

/** One line of a concat list file; the path is a real absolute path, single quotes in it are escaped the way ffmpeg reads them. */
export const hasControlChars = (value: string): boolean => /[\u0000-\u001f\u007f]/.test(value)

export const concatListLine = (path: string): string => `file '${path.replace(/'/g, "'\\''")}'`

export interface AudioOptions { audio?: string; mute?: boolean; volume?: number }

export function audioArgs(input: string, output: string, options: AudioOptions, overwrite: boolean): string[] {
  const volume = options.volume !== undefined ? ["-af", `volume=${options.volume}`] : []
  if (options.mute) return [...BASE, ...guardArgs(overwrite), ...inp(input), "-an", "-c:v", "copy", ...sizeLimit(), output]
  if (options.audio) {
    return [...BASE, ...guardArgs(overwrite), ...inp(input), ...inp(options.audio), "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-shortest", ...volume, ...sizeLimit(), output]
  }
  return [...BASE, ...guardArgs(overwrite), ...inp(input), "-c:v", "copy", ...volume, ...sizeLimit(), output]
}

export const probeArgs = (input: string): string[] => ["-v", "error", ...PROTOCOLS, "-print_format", "json", "-show_format", "-show_streams", input]

export interface MediaSummary {
  container: string | null
  durationSec: number | null
  sizeBytes: number | null
  bitrateKbps: number | null
  video: { codec: string | null; width: number | null; height: number | null; fps: number | null } | null
  audio: { codec: string | null; channels: number | null; sampleRate: number | null } | null
  streams: number
}

const num = (value: unknown): number | null => {
  const n = typeof value === "string" || typeof value === "number" ? Number(value) : NaN
  return Number.isFinite(n) ? n : null
}

function fraction(value: unknown): number | null {
  if (typeof value !== "string") return null
  const [a, b] = value.split("/").map(Number)
  if (!a || !b) return null
  return Math.round((a / b) * 100) / 100
}

/** What ffprobe's JSON says, reduced to what an agent needs. */
export function summarizeProbe(json: string): MediaSummary {
  let data: { format?: Record<string, unknown>; streams?: Array<Record<string, unknown>> }
  try {
    data = JSON.parse(json)
  } catch {
    throw new MediaError("ffprobe returned something that is not JSON")
  }
  const streams = Array.isArray(data.streams) ? data.streams : []
  const video = streams.find((stream) => stream.codec_type === "video")
  const audio = streams.find((stream) => stream.codec_type === "audio")
  const bitrate = num(data.format?.bit_rate)
  return {
    container: typeof data.format?.format_name === "string" ? data.format.format_name : null,
    durationSec: num(data.format?.duration) ?? num(video?.duration) ?? num(audio?.duration),
    sizeBytes: num(data.format?.size),
    bitrateKbps: bitrate === null ? null : Math.round(bitrate / 1000),
    video: video ? { codec: typeof video.codec_name === "string" ? video.codec_name : null, width: num(video.width), height: num(video.height), fps: fraction(video.avg_frame_rate) ?? fraction(video.r_frame_rate) } : null,
    audio: audio ? { codec: typeof audio.codec_name === "string" ? audio.codec_name : null, channels: num(audio.channels), sampleRate: num(audio.sample_rate) } : null,
    streams: streams.length,
  }
}

export function describeSummary(summary: MediaSummary): string {
  const parts: string[] = []
  if (summary.video) parts.push(`video ${summary.video.codec ?? "?"} ${summary.video.width ?? "?"}x${summary.video.height ?? "?"}${summary.video.fps ? ` ${summary.video.fps} fps` : ""}`)
  if (summary.audio) parts.push(`audio ${summary.audio.codec ?? "?"}${summary.audio.channels ? ` ${summary.audio.channels} ch` : ""}${summary.audio.sampleRate ? ` ${summary.audio.sampleRate} Hz` : ""}`)
  if (summary.durationSec !== null) parts.push(`${Math.round(summary.durationSec * 100) / 100} s`)
  if (summary.sizeBytes !== null) parts.push(`${Math.round(summary.sizeBytes / 1024)} KB`)
  return parts.join(", ") || "no streams found"
}
