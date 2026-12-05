import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"

/** Values leave the vault only through secrets/resolve.ts; these are its allowed importers. */
const ALLOWED = new Set([
  "src/main/lib/secrets/agent-tools.ts",
  "src/main/lib/secrets/redactor.ts",
  "src/main/lib/secrets/preview-env.ts",
  "src/main/lib/secrets/substitute.ts",
  // A plugin's own variables, read to start that plugin's MCP server (resolvePluginSecrets only).
  "src/main/lib/gora-plugins/variables.ts",
  // What a plugin installed from a URL or archive gave the hub: OAuth tokens and registration, or the owner's API key (resolvePluginSecrets only). Read to connect to that plugin's own server; never returned to a client or an engine.
  "src/main/lib/gora-plugins/hub/vault.ts",
  // The Telegram bot token (plugin "telegram", bot_token), read only to call the Bot API (resolvePluginSecrets only); it is never returned to a client.
  "src/main/lib/telegram/service.ts",
  // The WhatsApp Business token, app secret and verify token (plugin "whatsapp-business"), read only to call the Graph API and check webhook signatures (resolvePluginSecrets only); never returned to a client.
  "src/main/lib/business/channels/whatsapp/secrets.ts",
  // The owner's Figma personal access token (plugin "figma", FIGMA_TOKEN), read only to build the REST client of a Figma import (resolvePluginSecrets only); never returned to a client.
  "src/main/lib/design/figma-token.ts",
])

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe("vault import guard", () => {
  it("only the allow-listed modules import secrets/resolve", () => {
    const root = process.cwd()
    const offenders: string[] = []
    for (const file of walk(join(root, "src"))) {
      const rel = relative(root, file)
      if (rel.includes("__tests__") || /\.test\.tsx?$/.test(rel)) continue
      const text = readFileSync(file, "utf8")
      const inVault = rel.startsWith("src/main/lib/secrets/")
      const re = inVault ? /from\s+["']\.\/resolve["']/ : /from\s+["'][^"']*secrets\/resolve["']/
      if (re.test(text) && !ALLOWED.has(rel)) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })

  it("no router imports the vault's internals, and the store exposes no value reader", () => {
    const root = process.cwd()
    const routers = walk(join(root, "src/main/lib/trpc/routers")).filter(f => !f.includes("__tests__"))
    for (const f of routers) {
      const text = readFileSync(f, "utf8")
      expect(text, f).not.toMatch(/secrets\/(resolve|substitute|write-env)["']/)
    }
    expect(readFileSync(join(root, "src/main/lib/secrets/store.ts"), "utf8")).not.toMatch(/export function (?:get(?!SecretsVersion)|decrypt|reveal|read)\w*\(/)
  })
})
