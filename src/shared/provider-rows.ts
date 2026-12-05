/**
 * Settings → Провайдеры as data: one row per connection, composed from what
 * the server already knows (connect overview, OpenAI-compatible connections,
 * the model catalog, the models config). Pure, so the server builds it and
 * tests (and the preview harness) feed it plain objects.
 */
import { MODEL_PURPOSES, type ModelCatalog, type ModelPurpose } from "./model-config"
import type { PublicOpenAICompatibleProvider } from "./openai-compatible"
import { presetForBaseUrl, getProviderPreset } from "./provider-presets"

export type ProviderRowKind = "claude" | "codex" | "kimi" | "cursor" | "compatible" | "acp"
/** ok: works · attention: connected but something is missing · off: not connected · down: a server that does not answer · disabled: switched off by the owner */
export type ProviderRowStatus = "ok" | "attention" | "off" | "down" | "disabled"
/** How the connection is made; the renderer turns it into words. */
export type ProviderVia =
  | "subscription" | "accounts" | "api-key" | "endpoint" | "openrouter"
  | "chatgpt" | "openai-key" | "cli-key" | "account" | "moonshot-key" | "cursor-key"
  | "key" | "server" | "command"

export interface ProviderRow {
  /** Stable row id: the provider id for built-ins (claude-code, codex, kimi, cursor), `openai:<uuid>`, `acp:<id>`. */
  id: string
  kind: ProviderRowKind
  name: string
  status: ProviderRowStatus
  via: ProviderVia | null
  /** Account name, account count, host, model or command: the part of `via` that varies. */
  detail: string | null
  /** The id this connection has in the model catalog (what «Модели» stores in a choice). */
  modelProviderId: string
  /** Models offered in Gora (after the filter); null when the connection has none to count. */
  modelCount: number | null
  /** Models the server lists when a filter hides some of them. */
  modelTotal: number | null
  /** Purposes whose current choice runs on this connection. */
  usedFor: ModelPurpose[]
  /** Why a server connection is `down` (catalog reason, interface language). */
  reason?: string | null
  /** compatible only */
  baseUrl?: string
  hasApiKey?: boolean
  /** compatible only: the model this connection serves (default or first), to recognise a brand when the name does not. */
  modelHint?: string | null
  presetId?: string | null
  /** compatible only: Claude Code currently uses this provider's Anthropic endpoint. */
  claudeCode?: boolean
}

export interface ProviderRowsOverview {
  claude: {
    connected: boolean
    via: "subscription" | "api-key" | "openrouter" | "custom-endpoint" | null
    accountName: string | null
    accountCount: number
    customModel: { model: string; baseUrl: string } | null
    /** The Claude Code endpoint slot's base URL, whatever it points to (never the token). */
    endpointBaseUrl: string | null
  }
  availability: { providers: { codex: { available: boolean; credentialSource: "settings" | "oauth" | "cli" | null } } }
  cursor: { connected: boolean; cliInstalled: boolean }
  kimi: { installed: boolean; loggedIn: boolean; available: boolean; apiKey: { model: string } | null }
  openRouter: { connected: boolean }
  customAgents: Array<{ providerId: string; label: string; command: string; enabled: boolean; installed: boolean }>
}

export interface ProviderRowsInput {
  overview: ProviderRowsOverview
  compatible: readonly PublicOpenAICompatibleProvider[]
  catalog: ModelCatalog | null
  /** Each purpose's current choice (models.config → effective); only the provider id matters. */
  effective: Partial<Record<ModelPurpose, { choice: { provider: string } | null } | null>>
}

const norm = (url: string | null | undefined) => (url ?? "").replace(/\/+$/, "").toLowerCase()

function hostOf(baseUrl: string): string {
  try { return new URL(baseUrl).host } catch { return baseUrl }
}

export function composeProviderRows(input: ProviderRowsInput): ProviderRow[] {
  const { overview, catalog } = input
  const usedFor = (providerId: string): ProviderRow["usedFor"] =>
    MODEL_PURPOSES.filter(purpose => input.effective[purpose]?.choice?.provider === providerId)
  const entry = (providerId: string) => catalog?.providers.find(provider => provider.id === providerId)
  const count = (providerId: string): number | null => {
    const models = entry(providerId)?.models
    return models && models.length ? models.length : null
  }
  const base = (id: string, kind: ProviderRowKind, name: string, status: ProviderRowStatus) => ({
    id, kind, name, status, modelProviderId: id,
    modelCount: count(id), modelTotal: null as number | null, usedFor: usedFor(id),
  })

  const rows: ProviderRow[] = []
  const claude = overview.claude
  rows.push({
    ...base("claude-code", "claude", "Claude", claude.connected ? "ok" : "off"),
    via: !claude.connected ? null
      : claude.via === "subscription" ? (claude.accountCount > 1 ? "accounts" : "subscription")
      : claude.via === "api-key" ? "api-key"
      : claude.via === "openrouter" ? "openrouter"
      : claude.via === "custom-endpoint" ? "endpoint" : null,
    detail: claude.via === "subscription" ? (claude.accountCount > 1 ? String(claude.accountCount) : claude.accountName && claude.accountName !== "Claude subscription" ? claude.accountName : null)
      : claude.via === "custom-endpoint" ? claude.customModel ? hostOf(claude.customModel.baseUrl) : null : null,
  })
  const kimiConnected = overview.kimi.available
  rows.push({
    ...base("kimi", "kimi", "Kimi", kimiConnected ? "ok" : overview.kimi.installed || overview.kimi.loggedIn || overview.kimi.apiKey ? "attention" : "off"),
    via: overview.kimi.apiKey ? "moonshot-key" : overview.kimi.loggedIn ? "account" : null,
    detail: overview.kimi.apiKey?.model ?? null,
  })
  const codex = overview.availability.providers.codex
  rows.push({
    ...base("codex", "codex", "Codex", codex.available ? "ok" : "off"),
    via: !codex.available ? null : codex.credentialSource === "settings" ? "openai-key" : codex.credentialSource === "oauth" ? "chatgpt" : "cli-key",
    detail: null,
  })
  rows.push({
    ...base("cursor", "cursor", "Cursor", overview.cursor.connected ? (overview.cursor.cliInstalled ? "ok" : "attention") : "off"),
    via: overview.cursor.connected ? "cursor-key" : null,
    detail: null,
  })

  for (const provider of input.compatible) {
    const found = entry(provider.id)
    const status: ProviderRowStatus = !provider.enabled ? "disabled" : found?.available === false ? "down" : "ok"
    const preset = getProviderPreset(provider.presetId) ?? presetForBaseUrl(provider.baseUrl)
    const slot = norm(claude.endpointBaseUrl)
    const claudeCode = !!preset?.anthropicBaseUrl && !!slot && slot === norm(preset.anthropicBaseUrl)
    rows.push({
      ...base(provider.id, "compatible", provider.name, status),
      via: provider.hasApiKey ? "key" : "server",
      detail: hostOf(provider.baseUrl),
      modelCount: status === "disabled" ? null : (found?.models.length ?? provider.models.length) || null,
      modelTotal: found?.totalModels ?? null,
      reason: status === "down" ? found?.reason ?? null : null,
      baseUrl: provider.baseUrl,
      hasApiKey: provider.hasApiKey,
      modelHint: provider.defaultModel ?? provider.models[0] ?? null,
      presetId: provider.presetId ?? preset?.id ?? null,
      claudeCode,
    })
  }

  for (const agent of overview.customAgents) {
    rows.push({
      ...base(agent.providerId, "acp", agent.label, !agent.enabled ? "disabled" : agent.installed ? "ok" : "attention"),
      via: "command", detail: agent.command,
    })
  }
  return rows
}
