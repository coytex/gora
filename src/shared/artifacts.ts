/**
 * Gora artifacts: a rich visualization an agent publishes into a chat (an HTML page with JS charts, an SVG,
 * Markdown, a Mermaid diagram). Pure helpers shared by the tool (main), the renderer and the tests:
 * kinds, limits, the sandbox contract and the document an HTML artifact is rendered from.
 *
 * Security contract: an HTML/SVG artifact runs in an iframe with `sandbox="allow-scripts"` (no same-origin: an
 * opaque origin, no cookies, no storage, no Gora APIs), a strict CSP (no network except CDN script/style hosts),
 * no top navigation, no forms, no popups. Markdown and Mermaid are rendered by the app's own sanitized components.
 */

export const ARTIFACT_KINDS = ["html", "svg", "markdown", "mermaid"] as const
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]

/** `assets.kind` of every stored artifact version (owner_type "chat", owner_id the chat). */
export const ARTIFACT_ASSET_KIND = "chat-artifact"
export const ARTIFACT_ASSET_OWNER = "chat"
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024
export const MAX_ARTIFACT_VERSIONS = 20
export const MAX_ARTIFACTS_PER_CHAT = 60
export const MAX_ARTIFACT_TITLE = 120

export const ARTIFACT_TOOL_NAME = "artifact_publish"
export const ARTIFACT_LIST_TOOL_NAME = "artifact_list"

/** Script/style/font hosts an artifact may load libraries from (Chart.js, D3, mermaid, Plotly, fonts). */
export const ARTIFACT_CDN_HOSTS = [
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
] as const

/** The iframe `sandbox` attribute: scripts only. Never add allow-same-origin, allow-top-navigation, allow-popups, allow-forms. */
export const ARTIFACT_SANDBOX = "allow-scripts"

const CDN = ARTIFACT_CDN_HOSTS.join(" ")

/** Content-Security-Policy of an artifact document (a `<meta>` inside it and the iframe `csp` attribute). */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${CDN}`,
  `style-src 'unsafe-inline' ${CDN} https://fonts.googleapis.com`,
  `font-src data: ${CDN} https://fonts.gstatic.com`,
  `img-src data: blob: ${CDN}`,
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ")

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value)
}

export interface ArtifactKindInfo { ext: string; mime: string }
export const ARTIFACT_KIND_INFO: Record<ArtifactKind, ArtifactKindInfo> = {
  html: { ext: "html", mime: "text/html" },
  svg: { ext: "svg", mime: "image/svg+xml" },
  markdown: { ext: "md", mime: "text/markdown" },
  mermaid: { ext: "mmd", mime: "text/plain" },
}

/** One stored version of an artifact. */
export interface ArtifactVersion {
  n: number
  assetId: string
  size: number
  createdAt: number
}

export interface ArtifactMeta {
  id: string
  title: string
  kind: ArtifactKind
  createdAt: number
  updatedAt: number
  versions: ArtifactVersion[]
}

export const ARTIFACT_ID_PATTERN = /^art_[a-z0-9]{8,24}$/

/** Rough kind detection for a file the agent passes by path. */
export function artifactKindFromName(name: string): ArtifactKind | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase()
  if (ext === "html" || ext === "htm") return "html"
  if (ext === "svg") return "svg"
  if (ext === "md" || ext === "markdown") return "markdown"
  if (ext === "mmd" || ext === "mermaid") return "mermaid"
  return null
}

/** Why `content` cannot be a `kind` artifact, or null. */
export function validateArtifactContent(kind: ArtifactKind, content: string): string | null {
  if (!content.trim()) return "content is empty"
  const bytes = new TextEncoder().encode(content).length
  if (bytes > MAX_ARTIFACT_BYTES) return `content is ${Math.ceil(bytes / 1024)} KB, over the ${MAX_ARTIFACT_BYTES / 1048576} MB limit`
  if (kind === "svg" && !/<svg[\s>]/i.test(content)) return "an svg artifact must contain an <svg> element"
  return null
}

export interface ArtifactTheme {
  dark: boolean
}

const THEME_VARS = {
  light: { bg: "#ffffff", fg: "#14161a", muted: "#5d6470", border: "#e3e5e9", accent: "#0034ff", surface: "#f5f6f8" },
  dark: { bg: "#101216", fg: "#e9ebef", muted: "#9aa1ad", border: "#2a2e36", accent: "#6f8cff", surface: "#181b21" },
} as const

/** CSS variables + page defaults + a listener that switches them when the app theme changes (`postMessage({ goraTheme })`). */
export function artifactThemeHead(theme: ArtifactTheme): string {
  const css = (palette: Record<"bg" | "fg" | "muted" | "border" | "accent" | "surface", string>) =>
    `--gora-bg:${palette.bg};--gora-fg:${palette.fg};--gora-muted:${palette.muted};--gora-border:${palette.border};--gora-accent:${palette.accent};--gora-surface:${palette.surface}`
  const script = `(function(){var P=${JSON.stringify(THEME_VARS)};function A(d){var p=d?P.dark:P.light,r=document.documentElement,k;r.setAttribute('data-theme',d?'dark':'light');r.style.colorScheme=d?'dark':'light';for(k in p)r.style.setProperty('--gora-'+k,p[k]);}window.addEventListener('message',function(e){if(e.data&&typeof e.data.goraTheme==='string')A(e.data.goraTheme==='dark')});A(${theme.dark ? "true" : "false"});})();`
  return [
    `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">`,
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<style>:root{${css(theme.dark ? THEME_VARS.dark : THEME_VARS.light)};color-scheme:${theme.dark ? "dark" : "light"}}:where(body){background:var(--gora-bg);color:var(--gora-fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:16px}:where(html){height:100%}:where(body){min-height:100%;box-sizing:border-box}:where(svg){max-width:100%;height:auto}</style>`,
    `<script>${script}</script>`,
  ].join("")
}

/** The full document an HTML or SVG artifact is rendered from: our CSP meta and theme first, then the agent's content. */
export function buildArtifactDocument(kind: "html" | "svg", content: string, theme: ArtifactTheme): string {
  const head = artifactThemeHead(theme)
  if (kind === "svg") {
    return `<!doctype html><html><head>${head}<style>:where(body){display:grid;place-items:center;min-height:100vh;box-sizing:border-box}</style></head><body>${content}</body></html>`
  }
  // Our head is always the very first bytes of the page: a leading CSP <meta> is honoured by the parser, and the agent's own
  // <html>/<head> tags that follow are merged (a <head> inside the body is ignored, its children stay in place). Injecting
  // into the agent's <head> instead let a script placed before it run before the policy, or put the <meta> in the body, where
  // browsers ignore it. The same order is used by the phone (gora-mobile src/gora/artifacts.ts), where no iframe sandbox backs the CSP.
  const body = content.replace(/^\s*<!doctype[^>]*>/i, "")
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
}

/** `[title](gora-asset://assetId)` of a published version: the link a chat message carries (desktop shows a card, other clients a file). */
export function artifactMarkdown(title: string, assetId: string): string {
  const label = title.replace(/[[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim() || "artifact"
  return `[${label}](gora-asset://${assetId})`
}

/** Guidance paragraph for the system prompt of every engine. */
export const ARTIFACT_GUIDE =
  "When a visual explanation, chart, diagram, dashboard, interactive widget or formatted report would help more than text, publish an artifact with `artifact_publish` (kind html: a self-contained page with inline JS/CSS and libraries from cdnjs/jsdelivr/unpkg, no other network; svg; markdown; mermaid) and paste the markdown it returns into your reply: it shows as a live card that opens in a viewer. To change an artifact, call `artifact_publish` again with its artifactId (a new version, not a new artifact); `artifact_list` shows this chat's artifacts. Use CSS variables --gora-bg, --gora-fg, --gora-muted, --gora-border, --gora-accent and [data-theme] so it follows light and dark themes. The page fills the viewer window: make a chart or dashboard fill the viewport (a container of height 100vh, for Chart.js maintainAspectRatio: false) and keep it readable at about 960x600 as well, since the chat card shows it scaled down."
