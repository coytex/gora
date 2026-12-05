/*
 * Gora web service worker: the APP SHELL only.
 *
 * It answers exactly two kinds of request and lets every other one go to the network untouched (no respondWith):
 *   1. a URL that is in the precached shell list (entry chunks, CSS, icons, manifest): cache first, the names are hashed;
 *   2. a page navigation inside the scope: network first, the cached index.html when the network or the server is down.
 * Everything else (/trpc, /trpc-ws, /assets, /files, /preview, /uploads, /web/*, any POST, Range requests, other origins)
 * is never cached and never intercepted. This is an allowlist, not a denylist: a new API route cannot leak into the cache.
 *
 * A new worker waits (no skipWaiting on install) until the page shows «Доступна новая версия» and the user presses
 * «Обновить», which posts SKIP_WAITING.
 *
 * The version and the shell list below are substituted at build time by src/web/pwa/plugin.ts.
 */
const VERSION = "__GORA_SW_VERSION__"
const SHELL = /*__GORA_SW_SHELL__*/ []
const CACHE_PREFIX = "gora-shell-"
const CACHE_NAME = CACHE_PREFIX + VERSION
const NAVIGATION_TIMEOUT_MS = 4000

// First path segment of every route that belongs to the server, not to the shell. Defence in depth on top of the allowlist.
const SERVER_SEGMENTS = [
  "trpc", "trpc-ws", "assets", "files", "preview", "preview-t", "uploads", "bootstrap", "health", "models", "updates",
  "vault-objects", "voice", "executor", "web",
]

const scopeUrl = new URL(self.registration.scope)
const shellUrls = new Set(SHELL.map((path) => new URL(path, scopeUrl).href))

function firstSegment(pathname, prefix) {
  const rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname.replace(/^\//, "")
  return rest.split("/")[0] || ""
}

function isServerRoute(url) {
  return SERVER_SEGMENTS.includes(firstSegment(url.pathname, "/")) || SERVER_SEGMENTS.includes(firstSegment(url.pathname, scopeUrl.pathname))
}

/** What the worker does with a request: "shell", "navigation" or null (leave it to the network). */
function classify(request) {
  if (request.method !== "GET") return null
  if (request.headers.get("range")) return null
  const url = new URL(request.url)
  if (url.origin !== scopeUrl.origin) return null
  if (isServerRoute(url)) return null
  if (request.mode === "navigate") {
    if (!url.pathname.startsWith(scopeUrl.pathname)) return null
    const last = url.pathname.split("/").pop() || ""
    return last.includes(".") ? null : "navigation"
  }
  if (shellUrls.has(url.origin + url.pathname) && !url.search) return "shell"
  return null
}

async function fromShell(request) {
  const cache = await caches.open(CACHE_NAME)
  const hit = await cache.match(request.url)
  if (hit) return hit
  const response = await fetch(request)
  if (response.ok && response.type === "basic") await cache.put(request.url, response.clone())
  return response
}

async function navigate(request) {
  const cache = await caches.open(CACHE_NAME)
  const fallback = () => cache.match(scopeUrl.href)
  try {
    const timeout = new Promise((_resolve, reject) => setTimeout(() => reject(new Error("timeout")), NAVIGATION_TIMEOUT_MS))
    const response = await Promise.race([fetch(request), timeout])
    const type = response.headers.get("content-type") || ""
    if (response.ok && type.includes("text/html")) {
      await cache.put(scopeUrl.href, response.clone())
      return response
    }
    // A gateway error page is worse than the shell: the app boots and shows its own reconnecting state.
    if (response.status >= 500) return (await fallback()) || response
    return response
  } catch (_error) {
    return (await fallback()) || Response.error()
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll([...shellUrls].map((href) => new Request(href, { cache: "reload" })))),
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map((name) => caches.delete(name)))
      await self.clients.claim()
    })(),
  )
})

self.addEventListener("fetch", (event) => {
  const kind = classify(event.request)
  if (kind === "shell") event.respondWith(fromShell(event.request))
  else if (kind === "navigation") event.respondWith(navigate(event.request))
})

self.addEventListener("message", (event) => {
  const data = event.data
  if (data && data.type === "SKIP_WAITING") void self.skipWaiting()
  else if (data && data.type === "GET_VERSION" && event.source) event.source.postMessage({ type: "VERSION", version: VERSION })
})
