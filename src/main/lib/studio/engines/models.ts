/**
 * Студия engines: an engine's model spec as the catalog entry Студия shows. Local models are keyless and free: the price is
 * {unit:"free", usd:0}, so the estimate is exactly 0 and no approval or reserve applies. The id is `<engineId>/<modelId>`.
 */
import { STUDIO_AUDIO_FORMATS, STUDIO_LIMITS, withStudioModelDefaults, type StudioModel, type StudioProviderId, type StudioTarget } from "../../../../shared/studio"
import type { StudioEngineModelSpec, StudioEngineSpec } from "../../../../shared/studio-engines"
import { SDCPP_RUNS } from "./catalog-data"

export const localModelId = (engineId: string, modelId: string): string => `${engineId}/${modelId}`

/** `<engineId>/<modelId>` → both parts (the model id can itself contain slashes). */
export function parseLocalModelId(id: string): { engineId: string; modelId: string } | null {
  const slash = id.indexOf("/")
  if (slash <= 0 || slash === id.length - 1) return null
  return { engineId: id.slice(0, slash), modelId: id.slice(slash + 1) }
}

export const providerOfTarget = (target: StudioTarget): StudioProviderId => (target === "mac" ? "local-mac" : "local-server")

/** Longest side ↔ ratio → pixel size, rounded to 64 (the diffusion models want multiples of 8/16). */
export function imageSize(aspectRatio: string | undefined, longSide: number): { width: number; height: number } {
  const match = /^(\d+):(\d+)$/.exec(aspectRatio ?? "1:1")
  const a = match ? Number(match[1]) : 1
  const b = match ? Number(match[2]) : 1
  const round = (v: number) => Math.max(64, Math.round(v / 64) * 64)
  return a >= b ? { width: round(longSide), height: round((longSide * b) / a) } : { width: round((longSide * a) / b), height: round(longSide) }
}

/** The seconds one item of a transcript/speech/image model is expected to take, for the "slow" badge and the ETA. */
function expectedSeconds(m: StudioEngineModelSpec): number | null {
  if (m.kind === "transcript" && m.speed.realTimeFactor !== null) return Math.round(m.speed.realTimeFactor * 60)
  return m.speed.secondsPerItem
}

export function toStudioModel(engine: StudioEngineSpec, m: StudioEngineModelSpec): StudioModel {
  const base = {
    provider: providerOfTarget(engine.target), id: localModelId(engine.id, m.id), kind: m.kind, label: m.label, description: null,
    price: { unit: "free" as const, usd: 0 }, free: true,
    local: { engine: engine.id, target: engine.target, lane: engine.lane, expectedSeconds: expectedSeconds(m), realTimeFactor: m.speed.realTimeFactor, license: m.license, commercialOk: m.commercialOk, measured: m.speed.measured },
  }
  if (m.kind === "audio") {
    return withStudioModelDefaults({
      ...base, audioKind: m.audioKind ?? "speech", voices: m.voices, languages: m.languages,
      // Piper reads about 15 characters a second: a few thousand per request keeps one call to a minute or two.
      textMax: m.id.includes("Kokoro") ? 2000 : 3000, textTotalMax: STUDIO_LIMITS.speechTextMax,
      speed: { min: 0.5, max: 2 }, formats: [...STUDIO_AUDIO_FORMATS],
    })
  }
  if (m.kind === "transcript") {
    return withStudioModelDefaults({
      ...base, audioInput: "required", languages: m.languages, timestamps: ["segments", "words"], diarize: false,
      // A call that takes over ~5 min is split by audio-prep: 30 min of audio is ~3 min at turbo's speed on 4 threads.
      maxInputSeconds: 1800, maxInputBytes: 64 * 1024 * 1024,
    })
  }
  const run = m.sdcppRun ?? SDCPP_RUNS[m.id]
  return withStudioModelDefaults({
    ...base, aspectRatios: ["1:1", "3:2", "2:3", "16:9", "9:16"], resolutions: (run?.sides ?? [512]).map(String), maxCount: 1,
  })
}
