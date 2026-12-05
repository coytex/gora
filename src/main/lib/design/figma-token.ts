/**
 * The owner's Figma personal access token: write-only. It lives in the server's secret vault as a core row (`plugin::_gora-core::FIGMA_TOKEN`; a plugin id cannot start with an underscore, so no plugin lists, overwrites or expands it):
 * no agent can ask for it by name, the redactor strips it from tool output, and the screen only ever sees whether it is set and its last four
 * characters. Nothing here logs the value.
 */
import { resolvePluginSecrets } from "../secrets/resolve"
import { deletePluginSecret, setPluginSecret } from "../secrets/store"
import type { FigmaTokenStore } from "../../../shared/design-canvas/figma-source"

export const FIGMA_SECRET_SOURCE = "_gora-core"
export const FIGMA_SECRET_NAME = "FIGMA_TOKEN"
export const FIGMA_TOKEN_RE = /^[A-Za-z0-9_.-]{20,200}$/

export interface TokenBackend { get(): string | null; set(value: string): void; clear(): void }
export const vaultBackend: TokenBackend = {
  get: () => { try { return resolvePluginSecrets(FIGMA_SECRET_SOURCE)[FIGMA_SECRET_NAME] ?? null } catch { return null } },
  set: (v) => setPluginSecret(FIGMA_SECRET_SOURCE, FIGMA_SECRET_NAME, v),
  clear: () => { deletePluginSecret(FIGMA_SECRET_SOURCE, FIGMA_SECRET_NAME) },
}

export function createTokenStore(backend: TokenBackend = vaultBackend): FigmaTokenStore & { read(): string | null } {
  return {
    async status() { const t = backend.get(); return { configured: !!t, hint: t ? t.slice(-4) : null } },
    async set(token) {
      const t = token.trim()
      if (!FIGMA_TOKEN_RE.test(t)) throw new Error("This does not look like a Figma personal access token")
      backend.set(t)
    },
    async clear() { backend.clear() },
    read: () => backend.get(),
  }
}
