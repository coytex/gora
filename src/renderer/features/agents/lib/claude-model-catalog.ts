import type { ReasoningCapability } from "../../../../shared/model-config"

export interface ClaudeCatalogModel {
  id: string
  name: string
  description?: string
  /** The CLI's effort levels for this model (absent: unknown, the picker hides). */
  reasoning?: ReasoningCapability
}

export function resolveClaudeModelId(selected: string | null | undefined): string {
  return selected?.trim() ? selected : "default"
}

export function claudeCatalogOptions(models: readonly ClaudeCatalogModel[] | undefined, error: string | null) {
  return error ? [] : (models ?? []).map(model => {
    // The SDK may label a row only "Opus", with its current version in the
    // description. Use that runtime-provided version instead of a local table.
    const version = model.description?.startsWith(`${model.name} `)
      ? model.description.slice(model.name.length + 1).match(/^\d+(?:\.\d+)+\b/)?.[0]
      : undefined
    return { ...model, name: version ? `${model.name} ${version}` : model.name, version: "" }
  })
}

/** An unavailable catalog must never silently replace a user's current model. */
export function selectedClaudeModel(models: readonly ClaudeCatalogModel[], selectedId: string) {
  return models.find(model => model.id === selectedId) ?? { id: selectedId, name: selectedId }
}
