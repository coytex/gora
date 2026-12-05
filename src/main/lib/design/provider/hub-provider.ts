/** The generic design provider: the plugin's MCP tools, named by the overlay, called through the hub. */
import type { DesignCapability, DesignDevice } from "../../../../shared/plugin-ext"
import { fetchBytes, type NetOptions } from "../../gora-plugins/hub/net"
import type { PluginHub } from "../../gora-plugins/hub/hub"
import { ProviderError, type DesignProvider, type GenState } from "./types"

const MAX_HTML_BYTES = 8 * 1024 * 1024
const DEVICE_SENTENCE: Record<DesignDevice, string> = {
  m390: "Design this as a screen of a mobile app, 390 px wide.",
  web1200: "Design this as a page of a website for a desktop browser, 1200 px wide.",
}

type Json = Record<string, unknown>

function textOf(result: { content: Array<Record<string, unknown>> }): string {
  return result.content.filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text as string).join("\n")
}

function parseJson(result: { content: Array<Record<string, unknown>>; structured?: unknown }): Json {
  if (result.structured && typeof result.structured === "object") return result.structured as Json
  try {
    const parsed = JSON.parse(textOf(result))
    if (parsed && typeof parsed === "object") return parsed as Json
  } catch { /* handled below */ }
  throw new ProviderError("bad_answer", "the plugin did not answer with data")
}

const idOf = (value: unknown): string | null => (value && typeof value === "object" && typeof (value as Json).id === "string" ? ((value as Json).id as string) : null)

export interface HubProviderOptions {
  hub: PluginHub
  pluginId: string
  server: string
  caps: DesignCapability
  net?: NetOptions
  timeoutMs?: number
}

export function createHubDesignProvider(options: HubProviderOptions): DesignProvider {
  const { hub, pluginId, server, caps } = options
  const call = async (tool: string, args: Json) => {
    const result = await hub.call(pluginId, server, tool, args, { timeoutMs: options.timeoutMs ?? 60_000 })
    if (result.isError) throw new ProviderError("failed", textOf(result).slice(0, 300) || "the plugin refused")
    return result
  }
  return {
    async create({ brief, count, device, referenceIds }) {
      const result = await call(caps.create, {
        prompt: `${brief.trim()}\n\n${DEVICE_SENTENCE[device]}`,
        count,
        ...(referenceIds.length ? { reference_ids: referenceIds.slice(0, 5) } : {}),
      })
      const data = parseJson(result)
      const list = Array.isArray(data.data) ? data.data : [data]
      const remoteIds = list.map(idOf).filter((id): id is string => id !== null)
      if (!remoteIds.length) throw new ProviderError("bad_answer", "the plugin returned no generation")
      return { remoteIds: remoteIds.slice(0, count) }
    },
    async status(remoteId) {
      const data = parseJson(await call(caps.get, { id: remoteId }))
      const status = typeof data.status === "string" ? data.status : ""
      const state: GenState = status === "completed" ? "ready" : status === "failed" || status === "canceled" || status === "deleted" ? "failed" : "pending"
      const err = data.error
      const error = typeof err === "string" ? err : err && typeof err === "object" && typeof (err as Json).message === "string" ? ((err as Json).message as string) : undefined
      return { state, ...(state === "failed" ? { error: (error ?? status ?? "failed").slice(0, 300) } : {}) }
    },
    async html(remoteId) {
      if (caps.download) {
        const data = parseJson(await call(caps.download, { id: remoteId }))
        const url = typeof data.html_url === "string" ? data.html_url : typeof data.url === "string" ? data.url : null
        if (url) return (await fetchBytes(url, { maxBytes: MAX_HTML_BYTES, timeoutMs: 45_000, net: options.net })).bytes.toString("utf8")
      }
      if (!caps.html) throw new ProviderError("bad_answer", "the plugin cannot return the page")
      const result = await call(caps.html, { id: remoteId })
      const text = textOf(result)
      if (text.length > MAX_HTML_BYTES) throw new ProviderError("bad_answer", "the page is too large")
      if (/^\s*[{]/.test(text)) { try { const parsed = JSON.parse(text) as Json; if (typeof parsed.html === "string") return parsed.html } catch { /* plain text */ } }
      return text
    },
    ...(caps.account ? {
      async account() {
        try {
          const data = parseJson(await call(caps.account!, {}))
          const find = (value: unknown, depth = 0): number | null => {
            if (!value || typeof value !== "object" || depth > 3) return null
            for (const [key, item] of Object.entries(value as Json)) {
              if (typeof item === "number" && /credit|balance/i.test(key)) return item
              const nested = find(item, depth + 1)
              if (nested !== null) return nested
            }
            return null
          }
          return { credits: find(data) }
        } catch { return { credits: null } }
      },
    } : {}),
  }
}
