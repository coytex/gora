import type { ReactNode } from "react"
import type { ProviderRow } from "../../../shared/provider-rows"
import { getProviderPreset, presetForBaseUrl } from "../../../shared/provider-presets"
import { brandFromText, monogramOf, type ProviderBrandId } from "../../../shared/provider-brands"
import { ProviderBrandMark } from "../../components/ui/provider-brand-mark"
import { translate } from "../../lib/i18n"

export type ProviderTileInput = Partial<Pick<ProviderRow, "name" | "detail" | "modelHint" | "presetId" | "baseUrl" | "hasApiKey">> & Pick<ProviderRow, "kind"> & {
  /** Overrides the monogram letter (the «Другой, по URL» tile shows «+»). */
  monogram?: string
}

/** Which brand a row stands for, or null when it has none (a monogram is shown then). Never a generic glyph. */
export function providerBrand(row: ProviderTileInput): ProviderBrandId | null {
  switch (row.kind) {
    case "claude": return "anthropic"
    case "codex": return "openai"
    case "kimi": return "kimi"
    case "cursor": return "cursor"
    case "acp": return brandFromText(row.name, row.detail)
    case "compatible": {
      const preset = getProviderPreset(row.presetId) ?? (row.baseUrl ? presetForBaseUrl(row.baseUrl) : undefined)
      // A known service shows its own mark, or none: its model list (a reseller offers everyone's models) says nothing about who it is.
      if (preset) return preset.icon ?? null
      // Own server or a custom endpoint: the name, then the address, then (only without a key) the model it serves.
      return brandFromText(row.name) ?? brandFromText(row.baseUrl) ?? (row.hasApiKey ? null : brandFromText(row.modelHint))
    }
  }
}

/** The tile every provider shows: its brand mark, or the first letter of its name on the same neutral tile. */
export function providerTile(row: ProviderTileInput): { icon: ReactNode; className: string } {
  const brand = providerBrand(row)
  const className = "bg-muted text-foreground ring-1 ring-inset ring-foreground/[0.06]"
  if (brand) return { icon: <ProviderBrandMark brand={brand} className="size-[17px]" />, className }
  return { icon: <span aria-hidden className="text-[13px] font-semibold leading-none">{row.monogram ?? monogramOf(row.name)}</span>, className }
}

/** «подписка · 2 аккаунта», «ключ · api.outrun.to», «свой сервер · qwen:8080» — how a row is connected, in words. */
export function viaText(row: Pick<ProviderRow, "via" | "detail" | "status">): string {
  const t = translate
  const detail = row.detail ?? ""
  switch (row.via) {
    case "subscription": return detail ? t("providersPage.via.subscriptionNamed", { name: detail }) : t("providersPage.via.subscription")
    case "accounts": return t("providersPage.via.accounts", { count: detail })
    case "api-key": return t("providersPage.via.apiKey")
    case "endpoint": return detail ? t("providersPage.via.endpoint", { host: detail }) : t("providersPage.via.endpointBare")
    case "openrouter": return t("providersPage.via.openrouter")
    case "chatgpt": return t("providersPage.via.chatgpt")
    case "openai-key": return t("providersPage.via.openaiKey")
    case "cli-key": return t("providersPage.via.cliKey")
    case "account": return t("providersPage.via.account")
    case "moonshot-key": return t("providersPage.via.moonshotKey", { model: detail })
    case "cursor-key": return t("providersPage.via.cursorKey")
    case "key": return t("providersPage.via.key", { host: detail })
    case "server": return t("providersPage.via.server", { host: detail })
    case "command": return t("providersPage.via.command", { command: detail })
    default: return t(row.status === "attention" ? "providersPage.via.cliMissing" : "providersPage.via.notConnected")
  }
}
