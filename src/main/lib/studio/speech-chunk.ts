/**
 * Студия: long text for a speech model. A model takes at most `textMax` characters per request, so a longer text is cut at
 * sentence ends (never inside a word), each piece is spoken in sequence and the pieces are joined with ffmpeg into one file.
 */
import { mkdir, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { concatArgs, concatListLine, execRunner, MEDIA_TIMEOUT_MS, withMediaSlot, type MediaRunner } from "../media-process/ffmpeg"
import { cleanProviderText, StudioFailure, withoutPaths } from "./errors"

const SENTENCE_END = /(?<=[.!?…。！？]["'»”)\]]*)\s+/u
const CLAUSE_END = /(?<=[,;:—–-])\s+/u

/** `text` cut into pieces of at most `max` characters, in order, at the most natural place that fits; nothing but whitespace is lost. */
export function splitSpeechText(text: string, max: number): string[] {
  const limit = Math.max(1, Math.floor(max))
  const clean = text.trim()
  if (clean.length <= limit) return clean ? [clean] : []
  // Units that never straddle a break: sentences, with an over-long one cut at clauses, then words, then hard.
  const units: string[] = []
  for (const paragraph of clean.split(/\n{2,}/)) {
    for (const sentence of paragraph.split(SENTENCE_END)) {
      if (!sentence.trim()) continue
      units.push(...cutLong(sentence.trim(), limit))
    }
  }
  const pieces: string[] = []
  let current = ""
  for (const unit of units) {
    if (current && current.length + 1 + unit.length > limit) {
      pieces.push(current)
      current = unit
    } else {
      current = current ? `${current} ${unit}` : unit
    }
  }
  if (current) pieces.push(current)
  return pieces
}

function cutLong(sentence: string, limit: number): string[] {
  if (sentence.length <= limit) return [sentence]
  const out: string[] = []
  for (const clause of sentence.split(CLAUSE_END)) {
    if (clause.length <= limit) out.push(clause)
    else out.push(...cutWords(clause, limit))
  }
  // Clauses are packed back together by the caller's greedy loop only as separate units, so a sentence cut here stays cut.
  return out
}

function cutWords(clause: string, limit: number): string[] {
  const out: string[] = []
  let current = ""
  for (const word of clause.split(/\s+/)) {
    if (word.length > limit) {
      if (current) { out.push(current); current = "" }
      for (let at = 0; at < word.length; at += limit) out.push(word.slice(at, at + limit))
      continue
    }
    if (current && current.length + 1 + word.length > limit) {
      out.push(current)
      current = word
    } else {
      current = current ? `${current} ${word}` : word
    }
  }
  if (current) out.push(current)
  return out
}

/** Joins audio files, in order, into `output` (its extension picks the encoder). One file is copied through ffmpeg too, so the format is uniform. */
export async function concatAudioFiles(inputs: string[], output: string, options: { runner?: MediaRunner; signal?: AbortSignal } = {}): Promise<void> {
  if (inputs.length === 0) throw new StudioFailure("internal", "There is no audio to join")
  const runner = options.runner ?? execRunner
  await mkdir(dirname(output), { recursive: true })
  const list = `${output}.list.txt`
  await writeFile(list, `${inputs.map(concatListLine).join("\n")}\n`)
  try {
    await withMediaSlot(() => runner("ffmpeg", concatArgs(list, output, true, true), { timeoutMs: MEDIA_TIMEOUT_MS, signal: options.signal }), options.signal)
  } catch (error) {
    await rm(output, { force: true })
    throw new StudioFailure("speech-join-failed", cleanProviderText(`The speech pieces could not be joined: ${withoutPaths(error instanceof Error ? error.message : String(error))}`))
  } finally {
    await rm(list, { force: true })
  }
}

export const speechPiecePath = (dir: string, index: number): string => join(dir, `piece-${String(index).padStart(4, "0")}`)
