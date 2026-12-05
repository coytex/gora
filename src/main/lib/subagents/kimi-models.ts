import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { SubagentCatalogModel } from "../../../shared/subagent-selection"
import { kimiHome } from "../provider-connect/kimi"
import { acpReasoningCapability } from "../engines/acp/reasoning"

/**
 * Models of the Kimi Code CLI's own config (`~/.kimi-code/config.toml`,
 * `[models."<id>"]` sections): the ids `kimi --model` and its ACP session
 * take, with their display names and real thinking levels. Only the fields
 * needed here are read; a missing or unreadable config yields no models.
 */
export function parseKimiCliModels(toml: string): SubagentCatalogModel[] {
  const models: SubagentCatalogModel[] = []
  // `[models."id"]` only; `[models."id".sub]` tables are not models.
  for (const section of toml.split(/^\s*\[/m)) {
    const header = section.match(/^models\."([^"]+)"\]/)
    if (!header) continue
    const id = header[1]!.trim()
    if (!id || models.some(model => model.id === id)) continue
    const name = section.match(/^display_name\s*=\s*"([^"]*)"/m)?.[1]?.trim()
    // Its ACP `thinking` option (what a session answered, else this config): the levels Settings → Модели
    // offers, a task's or child's efforts, and «Ультракод» by fan-out where the levels are graded.
    const reasoning = acpReasoningCapability("kimi", id, () => toml)
    models.push({
      id, name: name || id,
      ...(reasoning?.levels.length ? { reasoning, efforts: [...reasoning.levels] } : {}),
      ...(reasoning?.ultra ? { ultra: reasoning.ultra } : {}),
    })
  }
  return models
}

/** The `[models."<id>"]` key `default_model` names (the key itself or its last part); null when it names none. */
export function parseKimiCliDefaultModel(toml: string): string | null {
  const wanted = toml.match(/^\s*default_model\s*=\s*"([^"]+)"/m)?.[1]?.trim()
  if (!wanted) return null
  const keys = [...toml.matchAll(/^\s*\[models\."([^"]+)"\]/gm)].map(match => match[1]!.trim())
  return keys.find(key => key === wanted) ?? keys.find(key => key.endsWith(`/${wanted}`)) ?? null
}

export function readKimiCliModels(home: string = kimiHome()): SubagentCatalogModel[] {
  try {
    return parseKimiCliModels(readFileSync(join(home, "config.toml"), "utf8"))
  } catch {
    return []
  }
}

/** The model Kimi Code CLI runs when none is named (its config's `default_model`). */
export function readKimiCliDefaultModel(home: string = kimiHome()): string | null {
  try {
    return parseKimiCliDefaultModel(readFileSync(join(home, "config.toml"), "utf8"))
  } catch {
    return null
  }
}
