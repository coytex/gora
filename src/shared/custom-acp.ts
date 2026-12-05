import { translateRu } from "./i18n/default-translate"
import type { Translate } from "./i18n"

/** Provider ids of user-defined ACP agents look like `acp:<id>`. */
export const CUSTOM_ACP_PREFIX = "acp:"

export type CustomAcpProviderId = `acp:${string}`

export function isCustomAcpProviderId(value: unknown): value is CustomAcpProviderId {
  return (
    typeof value === "string" &&
    value.startsWith(CUSTOM_ACP_PREFIX) &&
    /^[a-z0-9][a-z0-9-]{0,62}$/.test(value.slice(CUSTOM_ACP_PREFIX.length))
  )
}

export function customAcpProviderId(agentId: string): CustomAcpProviderId {
  return `${CUSTOM_ACP_PREFIX}${agentId}`
}

export function customAcpAgentId(providerId: CustomAcpProviderId): string {
  return providerId.slice(CUSTOM_ACP_PREFIX.length)
}

export interface CustomAcpTemplate {
  id: string
  label: string
  command: string
  args: string[]
  envKeys: string[]
  install: string
  note: string
}

/**
 * Starting points for common ACP agents. Flags change between CLI versions;
 * every field stays editable in Settings.
 */
export function customAcpTemplates(t: Translate = translateRu): CustomAcpTemplate[] {
  return [
  {
    id: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    args: ["--experimental-acp"],
    envKeys: ["GEMINI_API_KEY"],
    install: "npm install -g @google/gemini-cli",
    note: t("shared.customAcp.gemini.note"),
  },
  {
    id: "goose",
    label: "Goose",
    command: "goose",
    args: ["acp"],
    envKeys: [],
    install: "brew install block-goose-cli",
    note: t("shared.customAcp.goose.note"),
  },
  {
    id: "claude-acp",
    label: t("shared.customAcp.claudeAcp.label"),
    command: "npx",
    args: ["-y", "@zed-industries/claude-code-acp"],
    envKeys: ["ANTHROPIC_API_KEY"],
    install: t("shared.customAcp.claudeAcp.install"),
    note: t("shared.customAcp.claudeAcp.note"),
  },
  {
    id: "custom",
    label: t("shared.customAcp.custom.label"),
    command: "",
    args: [],
    envKeys: [],
    install: "",
    note: t("shared.customAcp.custom.note"),
  },
]
}
