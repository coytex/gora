/**
 * Студия, custom providers: the models a spec offers, as `StudioModel`s. Static entries come straight from the spec; a list
 * endpoint is read with the spec's JSONPaths and every entry gets the list's defaults. What a model can take is capped by what
 * its request template actually sends (a model "with reference images" whose template never sends one takes none).
 */
import { withStudioModelDefaults, type StudioModel, type StudioCustomProviderId } from "../../../../../shared/studio"
import {
  audioKindOfOperation, kindOfOperation, type StudioCustomModelAttrs, type StudioCustomModelList, type StudioCustomOperation,
  type StudioCustomProviderSpec,
} from "../../../../../shared/studio-custom-providers"
import { firstJsonPath, queryJsonPath } from "../../../../../shared/studio-jsonpath"
import { asString } from "../../http"
import { requestPlaceholders } from "./template"

/** Names the operation's request sends: which optional model abilities can work at all. */
export function operationUses(spec: StudioCustomProviderSpec, operation: StudioCustomOperation): Set<string> {
  const op = spec.operations[operation]
  if (!op) return new Set()
  if (op.shape === "http-recipe") return requestPlaceholders(op.recipe.submit)
  // The openai-compatible shapes send these.
  if (operation === "image") return new Set(["prompt", "model", "count", "resolution", "aspect_ratio"])
  if (operation === "speech") return new Set(["prompt", "model", "voice", "format", "speed", "instructions"])
  return new Set(["input_audio", "model", "language", "timestamps"])
}

export interface ModelContext {
  providerId: StudioCustomProviderId
  spec: StudioCustomProviderSpec
  /** The owner confirmed the declared prices: until then a price is flagged unverified. */
  pricesConfirmed: boolean
}

interface ModelBase { id: string; label?: string | undefined; description?: string | undefined; operation: StudioCustomOperation }

export function buildModel(context: ModelContext, base: ModelBase, attrs: StudioCustomModelAttrs): StudioModel {
  const { spec } = context
  const { operation } = base
  const uses = operationUses(spec, operation)
  const compat = spec.operations[operation]?.shape === "openai-compatible"
  const kind = kindOfOperation(operation)
  const audioKind = audioKindOfOperation(operation)
  const canImages = kind === "image" || kind === "video" ? uses.has("input_image") || uses.has("input_images") : false
  const imageInput = canImages ? (attrs.imageInput ?? "optional") : "none"
  const maxInputImages = imageInput === "none" ? 0 : Math.min(attrs.maxInputImages ?? (uses.has("input_images") ? 4 : 1), uses.has("input_images") ? 8 : 1)
  const price = attrs.price
  const unverified = price !== undefined && !context.pricesConfirmed
  return withStudioModelDefaults({
    provider: context.providerId, id: base.id, kind, label: base.label ?? base.id, description: base.description ?? null,
    imageInput, maxInputImages,
    aspectRatios: uses.has("aspect_ratio") ? (attrs.aspectRatios ?? []) : [],
    resolutions: uses.has("resolution") ? (attrs.resolutions ?? []) : [],
    durations: kind === "video" || audioKind === "music" || audioKind === "sfx" ? (uses.has("duration") ? (attrs.durations ?? []) : []) : [],
    maxCount: kind === "image" ? (uses.has("count") ? (attrs.maxCount ?? 1) : 1) : 1,
    audio: kind === "video" ? (uses.has("audio") && attrs.audio === true) : false,
    price: price ? { unit: price.unit, usd: price.usd, estimated: true, ...(unverified ? { unverified: true } : {}) } : null,
    audioKind,
    voices: audioKind === "speech" && uses.has("voice") ? (attrs.voices ?? []).map((voice) => ({ id: voice.id, label: voice.label, language: voice.language ?? null })) : [],
    languages: attrs.languages ?? [],
    textMax: audioKind === "speech" ? (attrs.textMax ?? (compat ? 4000 : null)) : null,
    textTotalMax: audioKind === "speech" ? (attrs.textTotalMax ?? null) : null,
    lyrics: audioKind === "music" && uses.has("lyrics") && attrs.lyrics === true,
    instrumental: audioKind === "music" && uses.has("instrumental") && attrs.instrumental === true,
    instructions: audioKind === "speech" && uses.has("instructions") && attrs.instructions === true,
    speed: audioKind === "speech" && uses.has("speed") ? (attrs.speed ?? null) : null,
    audioInput: kind === "transcript" ? "required" : "none",
    maxInputBytes: kind === "transcript" ? (attrs.maxInputBytes ?? 24 * 1024 * 1024) : null,
    maxInputSeconds: kind === "transcript" ? (attrs.maxInputSeconds ?? null) : null,
    timestamps: kind === "transcript" ? (attrs.timestamps ?? []) : [],
    diarize: kind === "transcript" && attrs.diarize === true,
    formats: kind === "audio" ? (attrs.formats ?? (compat && audioKind === "speech" ? ["mp3", "wav", "ogg", "flac"] : [])) : [],
    durationMax: kind === "audio" ? (attrs.durationMax ?? null) : null,
  })
}

export function staticModels(context: ModelContext, kind: StudioModel["kind"]): StudioModel[] {
  return context.spec.models
    .filter((model) => kindOfOperation(model.operation) === kind)
    .map((model) => {
      const { id, label, description, operation, ...attrs } = model
      return buildModel(context, { id, label, description, operation }, attrs)
    })
}

/** The models one list endpoint's answer describes. */
export function modelsFromList(context: ModelContext, list: StudioCustomModelList, json: unknown): StudioModel[] {
  const out: StudioModel[] = []
  for (const item of queryJsonPath(json, list.itemsPath)) {
    if (out.length >= list.limit) break
    const id = asString(firstJsonPath(item, list.idPath))
    if (!id || id.length > 200) continue
    if (list.filterPath !== undefined) {
      const value = firstJsonPath(item, list.filterPath)
      if (value !== list.filterEquals) continue
    }
    const label = list.labelPath ? asString(firstJsonPath(item, list.labelPath)) : null
    const description = list.descriptionPath ? asString(firstJsonPath(item, list.descriptionPath)) : null
    out.push(buildModel(context, { id, label: label?.slice(0, 100), description: description?.slice(0, 300), operation: list.operation }, list.defaults))
  }
  return out
}

