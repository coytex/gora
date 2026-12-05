/**
 * Demo mode: the renderer (and any <webview>) never reaches a model
 * provider's API, e.g. the model picker's «browse OpenRouter» list. Main
 * process calls have their own guards; this covers what the pages fetch.
 */

/** Provider API hosts; a subdomain of one is blocked too. */
export const DEMO_BLOCKED_PROVIDER_HOSTS = [
  "openrouter.ai",
  "api.openai.com",
  "auth.openai.com",
  "api.anthropic.com",
  "api.moonshot.ai",
  "api.moonshot.cn",
  "api.kimi.com",
  "generativelanguage.googleapis.com",
  "api.groq.com",
  "api.elevenlabs.io",
  "api.deepgram.com",
  "api.cloud.yandex.net",
] as const

/** Provider APIs that share a host with a website: blocked by path prefix. */
export const DEMO_BLOCKED_PROVIDER_PATHS = [
  { host: "chatgpt.com", path: "/backend-api" },
] as const

const underDomain = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`)

/** True for an http(s)/ws(s) URL of a provider API the demo must not reach. */
export function isDemoBlockedProviderUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) return false
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "")
  if (DEMO_BLOCKED_PROVIDER_HOSTS.some((domain) => underDomain(host, domain))) return true
  return DEMO_BLOCKED_PROVIDER_PATHS.some(({ host: domain, path }) =>
    underDomain(host, domain) && (parsed.pathname === path || parsed.pathname.startsWith(`${path}/`)))
}

/** The part of an Electron session this needs. */
export interface DemoWebRequestSession {
  webRequest: {
    onBeforeRequest(listener: (details: { url: string }, callback: (response: { cancel?: boolean }) => void) => void): void
  }
}

/** Cancel provider API requests on these sessions (demo mode only; the caller checks the flag). */
export function installDemoNetworkBlock(sessions: DemoWebRequestSession[], log: (line: string) => void = console.log): void {
  for (const target of new Set(sessions)) {
    target.webRequest.onBeforeRequest((details, callback) => {
      const cancel = isDemoBlockedProviderUrl(details.url)
      if (cancel) log(`[Demo] blocked a provider request: ${new URL(details.url).origin}`)
      callback({ cancel })
    })
  }
}
