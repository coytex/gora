import type {AssetInfo} from './assets';

/**
 * Artifacts an agent published in a chat (desktop `artifact_publish`): `[title](gora-asset://<version>)` where the asset is a `chat-artifact`
 * (html, svg, markdown or mermaid text, up to 2 MB). The phone shows it as a card and opens it in a sandboxed page. The contract below is the
 * desktop's `src/shared/artifacts.ts`: keep the two in step (CSP, hosts, theme variables, what the page may do).
 */
export const ARTIFACT_ASSET_KIND = 'chat-artifact';
export type ArtifactKind = 'html' | 'svg' | 'markdown' | 'mermaid';
/** `readArtifactText` hands the phone the whole text of a version (the store's cap is 2 MB); a bigger one is refused natively (PREVIEW_SIZE_LIMIT), never cut. */
export const ARTIFACT_MAX_BYTES = 2 * 1024 * 1024;
/** Script, style and font hosts an artifact may load libraries from (the desktop's list). */
export const ARTIFACT_CDN_HOSTS = ['https://cdnjs.cloudflare.com', 'https://cdn.jsdelivr.net', 'https://unpkg.com'] as const;
const CDN = ARTIFACT_CDN_HOSTS.join(' ');
/** The `<meta>` policy of an artifact page: no network but the library hosts, no frames, forms or base. */
export const ARTIFACT_CSP = [
  "default-src 'none'", `script-src 'unsafe-inline' 'unsafe-eval' ${CDN}`, `style-src 'unsafe-inline' ${CDN} https://fonts.googleapis.com`,
  `font-src data: ${CDN} https://fonts.gstatic.com`, `img-src data: blob: ${CDN}`, 'media-src data: blob:', "connect-src 'none'", "frame-src 'none'",
  "object-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ');
/** The mermaid build the diagram page loads (one of the allowed hosts, a pinned version). */
export const MERMAID_SRC = 'https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js';

const KINDS: Array<[ArtifactKind, RegExp, RegExp]> = [
  ['html', /^text\/html\b/iu, /\.html?$/iu], ['svg', /^image\/svg\+xml\b/iu, /\.svg$/iu], ['markdown', /^text\/markdown\b/iu, /\.(md|markdown)$/iu], ['mermaid', /^$/u, /\.(mmd|mermaid)$/iu],
];
/** The kind of a published artifact version, or null when the asset is not one (or its type is not a known artifact type). */
export function artifactKindOf(info: Pick<AssetInfo, 'name' | 'mime' | 'kind'>): ArtifactKind | null {
  if (info.kind !== ARTIFACT_ASSET_KIND) return null;
  return KINDS.find(([, mime, name]) => mime.test(info.mime) || name.test(info.name))?.[0] ?? null;
}
export const isArtifact = (info: Pick<AssetInfo, 'name' | 'mime' | 'kind'>) => artifactKindOf(info) !== null;
export const kindLabel = (kind: ArtifactKind) => kind === 'html' ? 'HTML' : kind === 'svg' ? 'SVG' : kind === 'markdown' ? 'Markdown' : 'Mermaid';
/** `Продажи-v2.html` -> `Продажи` (the store names a version `<title>[-vN].<ext>`). */
export const artifactTitle = (name: string) => name.replace(/\.[A-Za-z0-9]{1,12}$/u, '').replace(/-v\d+$/u, '') || name;

const THEME = {
  light: {bg: '#ffffff', fg: '#14161a', muted: '#5d6470', border: '#e3e5e9', accent: '#0034ff', surface: '#f5f6f8'},
  dark: {bg: '#101216', fg: '#e9ebef', muted: '#9aa1ad', border: '#2a2e36', accent: '#6f8cff', surface: '#181b21'},
} as const;
type Palette = Record<'bg' | 'fg' | 'muted' | 'border' | 'accent' | 'surface', string>;
const vars = (p: Palette) => `--gora-bg:${p.bg};--gora-fg:${p.fg};--gora-muted:${p.muted};--gora-border:${p.border};--gora-accent:${p.accent};--gora-surface:${p.surface}`;
/** CSP meta, theme variables (`--gora-*`, `[data-theme]`) and page defaults: the head the artifact's own content follows. */
export function artifactHead(dark: boolean): string {
  const p = dark ? THEME.dark : THEME.light;
  return `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<style>:root{${vars(p)};color-scheme:${dark ? 'dark' : 'light'}}:where(body){background:var(--gora-bg);color:var(--gora-fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:16px}:where(html){height:100%}:where(body){min-height:100%;box-sizing:border-box}:where(svg){max-width:100%;height:auto}</style>`
    + `<script>document.documentElement.setAttribute('data-theme','${dark ? 'dark' : 'light'}')</script>`;
}
const escapeHtml = (value: string) => value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

/** The page of an html, svg or mermaid artifact: our head first, then the agent's content (the desktop `buildArtifactDocument`). */
export function artifactDocument(kind: 'html' | 'svg' | 'mermaid', content: string, dark: boolean): string {
  const head = artifactHead(dark);
  if (kind === 'svg') return `<!doctype html><html><head>${head}<style>:where(body){display:grid;place-items:center;min-height:100vh;box-sizing:border-box}</style></head><body>${content}</body></html>`;
  if (kind === 'mermaid') {
    return `<!doctype html><html><head>${head}<style>:where(body){display:grid;place-items:center;min-height:100vh;box-sizing:border-box}</style></head><body><pre class="mermaid">${escapeHtml(content)}</pre><script src="${MERMAID_SRC}"></script><script>try{mermaid.initialize({startOnLoad:true,securityLevel:'strict',theme:'${dark ? 'dark' : 'default'}'})}catch(e){}</script></body></html>`;
  }
  // Our head is always the very first bytes: a leading CSP <meta> is honoured, while the agent's own <html>/<head> tags that follow are merged by the parser
  // (a <head> inside the body is ignored, its children stay where they are). A script before <head> or a <head> in the body can no longer outrun the policy.
  return `<!doctype html><html><head>${head}</head><body>${content.replace(/^\s*<!doctype[^>]*>/iu, '')}</body></html>`;
}
