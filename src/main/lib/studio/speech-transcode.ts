/**
 * Студия: speech the provider could not make in the owner's format. The provider is asked for a format it supports (see
 * openrouter-speech.ts) and the bytes are converted here with ffmpeg: raw PCM (with the sample rate and channels the provider
 * documents) or an already-encoded mp3/wav become mp3 or wav. ffmpeg runs through media-process/ffmpeg.ts: argument arrays only,
 * a shared concurrency cap, a timeout on every run, inputs restricted to files.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execRunner, MEDIA_TIMEOUT_MS, PROTOCOLS, sizeLimit, withMediaSlot, type MediaRunner } from "../media-process/ffmpeg"
import { cleanProviderText, StudioFailure, withoutPaths } from "./errors"
import type { SpeechTarget, SpeechWire } from "./adapters/openrouter-speech"

export interface SpeechConversion {
  from: SpeechWire
  to: SpeechTarget
  /** Raw PCM only: samples per second and channels. */
  rate: number
  channels: number
}

const BASE = ["-hide_banner", "-nostdin", "-loglevel", "error"]
const OUTPUT_CODEC: Record<SpeechTarget, string[]> = {
  wav: ["-c:a", "pcm_s16le"],
  mp3: ["-c:a", "libmp3lame", "-b:a", "128k"],
}
/** The speech a provider returns is minutes at most; a converted file is never much bigger than a wav of it. */
const OUTPUT_MAX_BYTES = 200 * 1024 * 1024

/** The ffmpeg arguments for one conversion (exported for tests). */
export function speechConvertArgs(input: string, output: string, conversion: SpeechConversion): string[] {
  const source = conversion.from === "pcm" ? ["-f", "s16le", "-ar", String(conversion.rate), "-ac", String(conversion.channels)] : []
  return [...BASE, "-y", ...PROTOCOLS, ...source, "-i", input, "-vn", ...OUTPUT_CODEC[conversion.to], ...sizeLimit(OUTPUT_MAX_BYTES), output]
}

/** `bytes` as `conversion.to`. Throws `speech-convert-failed` (text kept, paths dropped) when ffmpeg cannot do it. */
export async function convertSpeech(bytes: Buffer, conversion: SpeechConversion, options: { runner?: MediaRunner; signal?: AbortSignal } = {}): Promise<Buffer> {
  const runner = options.runner ?? execRunner
  const dir = await mkdtemp(join(tmpdir(), "gora-speech-"))
  const input = join(dir, `in.${conversion.from === "pcm" ? "pcm" : conversion.from}`)
  const output = join(dir, `out.${conversion.to}`)
  try {
    await writeFile(input, bytes)
    await withMediaSlot(() => runner("ffmpeg", speechConvertArgs(input, output, conversion), { timeoutMs: MEDIA_TIMEOUT_MS, signal: options.signal }), options.signal)
    const converted = await readFile(output)
    if (converted.length === 0) throw new Error("ffmpeg wrote no audio")
    return converted
  } catch (error) {
    if (options.signal?.aborted) throw new StudioFailure("canceled", null)
    throw new StudioFailure("speech-convert-failed", cleanProviderText(`The speech could not be converted to ${conversion.to}: ${withoutPaths(error instanceof Error ? error.message : String(error))}`))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
