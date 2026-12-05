/**
 * Plugins installed from a URL or an uploaded .zip («Плагины»): the types the tRPC contract shares between the server and
 * the screens, the limits of an archive, the list of recommended plugins and the capability overlays.
 *
 * A plugin here is declarative only: skills (SKILL.md) and remote MCP servers. Nothing in an archive is ever executed.
 * The core knows no plugin by name; what a plugin can do for «Схема» is read from `capabilities` (an overlay that belongs
 * to a recommended entry), never from code that mentions a service.
 */
import { z } from "zod"

export const EXT_OWNER_PREFIX = "ext:"
export const EXT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
/** Names that a plugin may not take: the catalog and the reserved names of Gora's own tools. */
export const EXT_RESERVED_IDS = ["gora", "claude", "codex", "kimi", "canvas", "design", "browser", "catalog", "mcp", "plugin", "plugins"] as const

export const EXT_LIMITS = {
  archiveBytes: 5 * 1024 * 1024,
  entries: 200,
  fileBytes: 2 * 1024 * 1024,
  totalBytes: 20 * 1024 * 1024,
  ratio: 100,
  jsonBytes: 64 * 1024,
  skillBytes: 64 * 1024,
  skills: 20,
  servers: 8,
  descriptionChars: 500,
  versionChars: 32,
  iconBytes: 200 * 1024,
  stageTtlMs: 15 * 60_000,
} as const

export const PLUGIN_ZIP_ASSET_KIND = "plugin-zip"

export const EXT_FORMATS = ["agent-plugins-1", "claude"] as const
export type ExtFormat = (typeof EXT_FORMATS)[number]

export const EXT_ERROR_REASONS = ["not_zip", "too_large", "bad_manifest", "unsafe_archive", "private_host", "no_provider", "not_connected", "cap_reached"] as const
export type ExtErrorReason = (typeof EXT_ERROR_REASONS)[number]

export interface ExtMeta {
  id: string
  name: string
  description: string
  version: string | null
  format: ExtFormat
  iconDataUrl: string | null
  homepage: string | null
}

export type AuthMode = "oauth" | "bearer" | "none"
export interface ExtServer { name: string; host: string; authModes: AuthMode[] }
export interface Unsupported { kind: "stdio" | "sse" | "hook" | "command" | "agent" | "script"; name: string; reason: string }
export interface AuthState { mode: AuthMode; status: "connected" | "needs-auth" | "error"; last4: string | null; expiresAt: number | null; error: string | null }
export interface ToolInfo { name: string; description: string; paid: boolean }

/** What a plugin can do for «Схема → Экраны»: the names of the plugin's MCP tools, by role. Read from the overlay only. */
export const designCapabilitySchema = z.object({
  /** Starts generations: `{prompt, count, reference_ids}` in, one generation or a list of them out. */
  create: z.string().max(80),
  wait: z.string().max(80).optional(),
  /** Returns the HTML of a finished generation. */
  html: z.string().max(80).optional(),
  /** Returns `{html_url}` of a finished generation (preferred over `html`: the page is not copied through the model). */
  download: z.string().max(80).optional(),
  /** Returns the state of one generation. */
  get: z.string().max(80),
  account: z.string().max(80).optional(),
}).strict()
export type DesignCapability = z.infer<typeof designCapabilitySchema>

export interface ExtCapabilities { design?: DesignCapability }

export interface RecommendedExt {
  id: string
  name: string
  descriptionRu: string
  url: string
  /** The plugin may have been installed from this very address by hand: the overlay applies by URL, never by name. */
  capabilities: ExtCapabilities
  /** Tools that cost the owner money: agents call them only when the project allows it. */
  paidTools: string[]
  /** The plugin's own icon (bundled, so the card shows it before the install). */
  iconDataUrl?: string
  /** Tools that delete or publish the owner's work: never given to agents, whatever the project allows. */
  ownerOnlyTools?: string[]
}

export const RECOMMENDED_EXT_PLUGINS: readonly RecommendedExt[] = [
  {
    id: "juice",
    name: "Juice",
    // i18n-ignore: catalog data (the entry's own Russian text, like plugin-catalog.curated.json)
    descriptionRu: "Дизайн сайтов, экранов приложений, писем и слайдов: готовая страница по описанию, до 4 вариантов.",
    url: "https://tryjuice.ai/platform/plugins/juice/juice-plugin.zip",
    capabilities: {
      design: { create: "create_generation", wait: "wait_for_generation", html: "get_generation_html", download: "get_generation_download_url", get: "get_generation", account: "get_account" },
    },
    paidTools: ["create_generation"],
    iconDataUrl: "data:image/png;base64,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",
    ownerOnlyTools: ["delete_generation", "share_generation", "unshare_generation"],
  },
]

export const recommendedByUrl = (url: string): RecommendedExt | undefined => RECOMMENDED_EXT_PLUGINS.find((item) => item.url === url)

export const extOwner = (id: string) => `${EXT_OWNER_PREFIX}${id}`
export const isExtOwner = (owner: string) => owner.startsWith(EXT_OWNER_PREFIX)
export const extIdOf = (owner: string) => owner.slice(EXT_OWNER_PREFIX.length)

export type ExtSource = { kind: "url"; url: string } | { kind: "upload"; uploadId: string } | { kind: "recommended"; id: string }

export interface ExtOrigin {
  kind: "url" | "zip" | "recommended" | "catalog"
  url: string | null
  sha256: string
  version: string | null
  format: ExtFormat
  installedAt: number
}

/** The state a design plugin is attached to a project with (`.gora/design/provider.json`; no secrets). */
export const providerFileSchema = z.object({
  plugin: z.string().regex(EXT_ID),
  agentsMayGenerate: z.boolean().default(false),
  dailyCap: z.number().int().min(0).max(200).default(20),
}).strict()
export type ProviderFile = z.infer<typeof providerFileSchema>

export const DESIGN_DEVICES = { m390: { w: 390, h: 844 }, web1200: { w: 1200, h: 800 } } as const
export type DesignDevice = keyof typeof DESIGN_DEVICES
