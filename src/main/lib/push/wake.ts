/**
 * Wake-ups for phones that are not connected live: a content-free POST to the UnifiedPush endpoint the phone registered.
 * Nothing readable goes through the push server. Logs carry the host only, never the path (the path is the secret).
 */
import { lookup } from "node:dns/promises"
import { checkPushEndpoint, isPrivateAddress } from "../../../shared/push-endpoint"

export type WakeResult = "ok" | "gone" | "failed" | "refused"

export interface SendOptions {
  body?: string
  allowPrivate: boolean
  timeoutMs?: number
  fetchImpl?: typeof fetch
  resolve?: (host: string) => Promise<string[]>
  log?: (line: string) => void
}

export const WAKE_BODY = "gora:wake"
const defaultResolve = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((entry) => entry.address)

export const pushAllowsPrivate = (): boolean => process.env.GORA_PUSH_ALLOW_PRIVATE === "1"

export async function sendWake(endpoint: string, options: SendOptions): Promise<WakeResult> {
  const log = options.log ?? ((line: string) => console.warn(line))
  const check = checkPushEndpoint(endpoint, { allowPrivate: options.allowPrivate })
  if (!check.ok) {
    log(`[push] refused endpoint reason=${check.reason}`)
    return "refused"
  }
  const host = check.url.hostname
  const where = check.url.host
  try {
    if (!options.allowPrivate) {
      const addresses = /^[\d.]+$|:/.test(host) ? [host] : await (options.resolve ?? defaultResolve)(host)
      if (addresses.length === 0 || addresses.some((address) => isPrivateAddress(address))) {
        log(`[push] refused host=${where} reason=private-address`)
        return "refused"
      }
    }
    const response = await (options.fetchImpl ?? fetch)(check.url, {
      method: "POST",
      body: options.body ?? WAKE_BODY,
      headers: { "content-type": "text/plain", ttl: "600", urgency: "high" },
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    })
    if (response.status >= 200 && response.status < 300) return "ok"
    if (response.status === 404 || response.status === 410) {
      log(`[push] endpoint gone host=${where} status=${response.status}`)
      return "gone"
    }
    log(`[push] wake failed host=${where} status=${response.status}`)
    return "failed"
  } catch (error) {
    log(`[push] wake failed host=${where} error=${error instanceof Error ? error.name : "unknown"}`)
    return "failed"
  }
}
