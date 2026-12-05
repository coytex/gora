import { withStudioModelDefaults, withStudioParamsDefaults, type StudioGeneration, type StudioModel } from "../../../shared/studio"

export const model = (patch: Partial<StudioModel> = {}): StudioModel => withStudioModelDefaults({
  provider: "openrouter", id: "black-forest-labs/flux.2-pro", kind: "image", label: "FLUX.2 Pro", description: null,
  imageInput: "none", maxInputImages: 0, aspectRatios: [], resolutions: [], durations: [], maxCount: 1, audio: false, price: null,
  ...patch,
})

export const generation = (patch: Partial<StudioGeneration> = {}): StudioGeneration => ({
  id: "g1", source: { kind: "owner" }, kind: "image", provider: "openrouter", model: "black-forest-labs/flux.2-pro", modelLabel: "FLUX.2 Pro", prompt: "a red fox in the snow",
  params: withStudioParamsDefaults(),
  transcript: null,
  inputAssetIds: [], status: "done", error: null, progress: null,
  outputs: [{ assetId: "aaaaaaaa0001", mime: "image/png", bytes: 1000, width: 1024, height: 1024, durationSec: null }],
  costUsd: 0.04, costEstimated: false, favorite: false, createdAt: new Date(2026, 10, 27, 14, 5).getTime(), startedAt: null, finishedAt: null,
  ...patch,
})
