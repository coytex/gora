/**
 * Студия: what the bytes of a generated file are. The type is read from the bytes (a provider's Content-Type is a hint, a CDN
 * error page can wear any label), and the size of a picture from its header. Video sizes come from ffprobe when the machine
 * has it; without it they stay unknown, which the renderer handles.
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const run = promisify(execFile)

/** The file type from its first bytes: the formats Studio stores, else null. */
export function sniffMime(head: Buffer): string | null {
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png"
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg"
  if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp"
  if (head.length >= 6 && /^GIF8[79]a$/.test(head.toString("latin1", 0, 6))) return "image/gif"
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp") {
    const brand = head.toString("latin1", 8, 12)
    if (/^(M4A |M4B |M4P |F4A )$/.test(brand)) return "audio/mp4"
    if (brand === "avif" || brand === "avis") return "image/avif"
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return "image/heic"
    return brand === "qt  " ? "video/quicktime" : "video/mp4"
  }
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "video/webm"
  return sniffAudioMime(head)
}

/**
 * The audio formats Studio stores, from the first bytes: mp3 (an ID3 tag, or a frame sync), wav, ogg (Vorbis and Opus), flac and
 * an ADTS aac stream. An m4a is told by its ftyp brand in `sniffMime`; a webm audio file looks like a video there and is
 * relabelled by the caller once a probe says it has no picture.
 */
export function sniffAudioMime(head: Buffer): string | null {
  if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WAVE") return "audio/wav"
  if (head.length >= 4 && head.toString("latin1", 0, 4) === "OggS") return "audio/ogg"
  if (head.length >= 4 && head.toString("latin1", 0, 4) === "fLaC") return "audio/flac"
  if (head.length >= 3 && head.toString("latin1", 0, 3) === "ID3") return "audio/mpeg"
  if (head.length >= 2 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0) {
    const second = head[1]!
    // ADTS: layer bits 00 and the protection-absent syntax of an AAC stream.
    if ((second & 0xf6) === 0xf0) return "audio/aac"
    // MPEG audio: a version other than the reserved one and a layer other than the reserved one.
    if (((second >> 3) & 3) !== 1 && ((second >> 1) & 3) !== 0) return "audio/mpeg"
  }
  return null
}

export const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/heic": "heic",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/opus": "ogg", "audio/flac": "flac",
  "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/webm": "webm",
}

/** A video container that holds only sound is an audio file: the label a probe's «no picture» earns. */
export const AUDIO_RELABEL: Record<string, string> = { "video/webm": "audio/webm", "video/mp4": "audio/mp4" }

export interface Dimensions { width: number; height: number }

function pngSize(b: Buffer): Dimensions | null {
  return b.length >= 24 ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null
}

function jpegSize(b: Buffer): Dimensions | null {
  let offset = 2
  while (offset + 9 < b.length) {
    if (b[offset] !== 0xff) { offset += 1; continue }
    const marker = b[offset + 1]!
    if (marker === 0xff) { offset += 1; continue }
    // SOF0-SOF15 except the DHT (C4), JPG (C8) and DAC (CC) markers carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: b.readUInt16BE(offset + 5), width: b.readUInt16BE(offset + 7) }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    offset += 2 + b.readUInt16BE(offset + 2)
  }
  return null
}

function webpSize(b: Buffer): Dimensions | null {
  if (b.length < 30) return null
  const chunk = b.toString("latin1", 12, 16)
  if (chunk === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) }
  if (chunk === "VP8L") {
    const bits = b.readUInt32LE(21)
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }
  }
  if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
  return null
}

/** Width and height of a PNG, JPEG or WebP from its header (the whole file is not needed), else null. */
export function imageSize(head: Buffer, mime: string): Dimensions | null {
  const size = mime === "image/png" ? pngSize(head) : mime === "image/jpeg" ? jpegSize(head) : mime === "image/webp" ? webpSize(head) : null
  return size && size.width > 0 && size.height > 0 ? size : null
}

export type ProbeRunner = (command: string, args: string[]) => Promise<{ stdout: string }>

export interface VideoInfo { width: number | null; height: number | null; durationSec: number | null }

/** Size and length of a video through ffprobe. Optional: no ffprobe, a broken file or a timeout all give nulls. */
export async function probeVideo(path: string, exec: ProbeRunner = (command, args) => run(command, args, { timeout: 15_000 })): Promise<VideoInfo> {
  try {
    const { stdout } = await exec("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", path])
    const parsed = JSON.parse(stdout) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } }
    const stream = parsed.streams?.[0]
    const duration = Number(parsed.format?.duration)
    return {
      width: Number.isInteger(stream?.width) ? stream!.width! : null,
      height: Number.isInteger(stream?.height) ? stream!.height! : null,
      durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 10) / 10 : null,
    }
  } catch {
    return { width: null, height: null, durationSec: null }
  }
}

export interface AudioInfo {
  durationSec: number | null
  /** Null when the probe could not tell (no ffprobe, a broken file). */
  hasAudio: boolean | null
  hasVideo: boolean | null
}

/** Length and stream types of an audio or video file through ffprobe. Optional: any failure gives nulls. */
export async function probeAudio(path: string, exec: ProbeRunner = (command, args) => run(command, args, { timeout: 30_000 })): Promise<AudioInfo> {
  try {
    const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type:format=duration", "-of", "json", path])
    const parsed = JSON.parse(stdout) as { streams?: { codec_type?: string }[]; format?: { duration?: string } }
    const duration = Number(parsed.format?.duration)
    const types = (parsed.streams ?? []).map((stream) => stream.codec_type)
    return {
      durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration * 10) / 10 : null,
      hasAudio: types.includes("audio"),
      hasVideo: types.includes("video"),
    }
  } catch {
    return { durationSec: null, hasAudio: null, hasVideo: null }
  }
}
