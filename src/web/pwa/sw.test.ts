// The real sw.js, run in a vm with a fake service-worker scope: it must cache the shell and nothing else.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import vm from "node:vm"
import { describe, expect, it } from "vitest"

const SOURCE = readFileSync(join(__dirname, "sw.js"), "utf8")
const SHELL = ["./", "manifest.webmanifest", "icons/icon-192.png", "web-assets/index-abc.js", "web-assets/main-def.js", "web-assets/index-abc.css"]

type Handler = (event: any) => void
interface Rig {
  handlers: Record<string, Handler>
  caches: Map<string, Map<string, Response>>
  puts: string[]
  fetched: string[]
  skipWaiting: number
  claimed: number
  fetchImpl: { current: (req: Request) => Promise<Response> }
}

function boot(scope: string, shell: string[] = SHELL, version = "v1", existing: Map<string, Map<string, Response>> = new Map()): Rig {
  const rig: Rig = { handlers: {}, caches: existing, puts: [], fetched: [], skipWaiting: 0, claimed: 0, fetchImpl: { current: async () => new Response("<html>", { headers: { "content-type": "text/html" } }) } }
  const openCache = async (name: string) => {
    if (!rig.caches.has(name)) rig.caches.set(name, new Map())
    const store = rig.caches.get(name)!
    return {
      // like the real Cache: every match is a fresh Response
      match: async (key: string) => store.get(key)?.clone(),
      put: async (key: string, response: Response) => { rig.puts.push(key); store.set(key, response) },
      addAll: async (requests: Request[]) => { for (const request of requests) { rig.fetched.push(request.url); store.set(request.url, new Response("x")) } },
    }
  }
  const self: any = {
    registration: { scope },
    clients: { claim: async () => { rig.claimed++ } },
    skipWaiting: async () => { rig.skipWaiting++ },
    addEventListener: (type: string, handler: Handler) => { rig.handlers[type] = handler },
  }
  const sandbox: any = {
    self, URL, Request, Response, Promise, setTimeout, clearTimeout,
    caches: { open: openCache, keys: async () => [...rig.caches.keys()], delete: async (name: string) => rig.caches.delete(name) },
    fetch: (request: Request) => rig.fetchImpl.current(request),
  }
  const source = SOURCE.replace("__GORA_SW_VERSION__", version).replace("/*__GORA_SW_SHELL__*/ []", JSON.stringify(shell))
  vm.runInNewContext(source, sandbox)
  return rig
}

function fetchEvent(rig: Rig, url: string, init: { method?: string; mode?: RequestMode; headers?: Record<string, string> } = {}) {
  const request = new Request(url, { method: init.method ?? "GET", headers: init.headers })
  Object.defineProperty(request, "mode", { value: init.mode ?? "cors" })
  let answered: Promise<Response> | undefined
  const event = { request, respondWith: (p: Promise<Response>) => { answered = p }, waitUntil: () => undefined }
  rig.handlers.fetch!(event)
  return { answered }
}

const SCOPES = ["https://box.tail1234.ts.net/", "https://box.tail1234.ts.net/app/", "http://127.0.0.1:5180/"]

describe("service worker: API and data are never touched", () => {
  const API = ["trpc/agents.list?batch=1", "trpc-ws", "assets/abc.png", "files/proj/readme.md", "preview/3000/", "preview-t/ticket/3000/x", "uploads/sha", "web/session", "bootstrap", "health", "models/x", "updates/latest.json", "vault-objects/1", "voice/tts", "executor/ws"]
  for (const scope of SCOPES) {
    const origin = new URL(scope).origin
    const inScope = new URL(scope).pathname
    it(`never answers an API route (scope ${scope})`, () => {
      const rig = boot(scope)
      for (const path of API) {
        for (const prefix of ["/", inScope]) {
          const url = `${origin}${prefix}${path}`
          for (const mode of ["cors", "navigate", "no-cors"] as const) {
            expect(fetchEvent(rig, url, { mode }).answered, `${mode} ${url}`).toBeUndefined()
          }
        }
      }
      expect(rig.puts).toEqual([])
    })
  }

  it("ignores POST, PUT, Range and cross-origin requests even for shell URLs", () => {
    const rig = boot("https://box.ts.net/")
    expect(fetchEvent(rig, "https://box.ts.net/web-assets/main-def.js", { method: "POST" }).answered).toBeUndefined()
    expect(fetchEvent(rig, "https://box.ts.net/web-assets/main-def.js", { method: "PUT" }).answered).toBeUndefined()
    expect(fetchEvent(rig, "https://box.ts.net/web-assets/main-def.js", { headers: { range: "bytes=0-10" } }).answered).toBeUndefined()
    expect(fetchEvent(rig, "https://evil.example/web-assets/main-def.js").answered).toBeUndefined()
  })

  it("leaves lazy chunks, unknown assets and URLs with a query to the network", () => {
    const rig = boot("https://box.ts.net/")
    expect(fetchEvent(rig, "https://box.ts.net/web-assets/monaco-123.js").answered).toBeUndefined()
    expect(fetchEvent(rig, "https://box.ts.net/web-assets/main-def.js?v=2").answered).toBeUndefined()
    expect(fetchEvent(rig, "https://box.ts.net/some/random.json").answered).toBeUndefined()
  })

  it("does not answer navigations outside the scope or to files", () => {
    const rig = boot("https://box.ts.net/app/")
    expect(fetchEvent(rig, "https://box.ts.net/other/", { mode: "navigate" }).answered).toBeUndefined()
    expect(fetchEvent(rig, "https://box.ts.net/app/report.pdf", { mode: "navigate" }).answered).toBeUndefined()
  })
})

describe("service worker: shell", () => {
  it("precaches exactly the shell list on install, resolved against the scope", async () => {
    const rig = boot("https://box.ts.net/app/")
    let done: Promise<unknown> | undefined
    rig.handlers.install!({ waitUntil: (p: Promise<unknown>) => { done = p } })
    await done
    expect(rig.fetched.sort()).toEqual(SHELL.map((p) => new URL(p, "https://box.ts.net/app/").href).sort())
    expect(rig.skipWaiting).toBe(0)
  })

  it("serves shell files cache first and stores nothing new for them", async () => {
    const rig = boot("https://box.ts.net/")
    let done: Promise<unknown> | undefined
    rig.handlers.install!({ waitUntil: (p: Promise<unknown>) => { done = p } })
    await done
    let calls = 0
    rig.fetchImpl.current = async () => { calls++; return new Response("net") }
    const { answered } = fetchEvent(rig, "https://box.ts.net/web-assets/main-def.js")
    expect(await (await answered!).text()).toBe("x")
    expect(calls).toBe(0)
  })

  it("navigation: network first, caches index.html, falls back to it offline and on 5xx", async () => {
    const rig = boot("https://box.ts.net/")
    rig.fetchImpl.current = async () => new Response("<html>fresh", { headers: { "content-type": "text/html" } })
    const fresh = fetchEvent(rig, "https://box.ts.net/", { mode: "navigate" })
    expect(await (await fresh.answered!).text()).toBe("<html>fresh")
    expect(rig.puts).toEqual(["https://box.ts.net/"])

    rig.fetchImpl.current = async () => { throw new TypeError("offline") }
    const offline = fetchEvent(rig, "https://box.ts.net/some/route", { mode: "navigate" })
    expect(await (await offline.answered!).text()).toBe("<html>fresh")

    rig.fetchImpl.current = async () => new Response("bad gateway", { status: 502, headers: { "content-type": "text/html" } })
    const gateway = fetchEvent(rig, "https://box.ts.net/", { mode: "navigate" })
    expect(await (await gateway.answered!).text()).toBe("<html>fresh")
    expect(rig.puts).toEqual(["https://box.ts.net/"])
  })

  it("a non-HTML navigation answer (a login redirect target, a JSON error) is passed through and not cached", async () => {
    const rig = boot("https://box.ts.net/")
    rig.fetchImpl.current = async () => new Response("{}", { headers: { "content-type": "application/json" } })
    const { answered } = fetchEvent(rig, "https://box.ts.net/", { mode: "navigate" })
    expect(await (await answered!).text()).toBe("{}")
    expect(rig.puts).toEqual([])
  })
})

describe("service worker: lifecycle", () => {
  it("activate removes old shell caches only and claims clients", async () => {
    const existing = new Map<string, Map<string, Response>>([["gora-shell-old", new Map()], ["gora-shell-v1", new Map()], ["someone-else", new Map()]])
    const rig = boot("https://box.ts.net/", SHELL, "v1", existing)
    let done: Promise<unknown> | undefined
    rig.handlers.activate!({ waitUntil: (p: Promise<unknown>) => { done = p } })
    await done
    expect([...rig.caches.keys()].sort()).toEqual(["gora-shell-v1", "someone-else"])
    expect(rig.claimed).toBe(1)
  })

  it("waits for the page: SKIP_WAITING activates it, nothing else does", () => {
    const rig = boot("https://box.ts.net/")
    rig.handlers.message!({ data: { type: "other" } })
    expect(rig.skipWaiting).toBe(0)
    rig.handlers.message!({ data: { type: "SKIP_WAITING" } })
    expect(rig.skipWaiting).toBe(1)
  })
})
