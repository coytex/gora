/**
 * Entry of the throwaway update server the end-to-end test starts as its own process (bundled by the test with
 * esbuild; `lib/db/kv` is replaced by an in-memory stub so nothing can touch a real profile database).
 *
 * It is the real server half: `configureUpdates` + the real server router's `updates.latest` (device caller, role with no
 * areas, so the device-role map is enforced) answering `GET /trpc/updates.latest?input=<json>`, and the real `/updates` handler behind a bearer token
 * check like the headless server's device auth. Every `/updates` request is logged as one JSON line on stdout.
 */
import { createServer } from "node:http"
import { createHeadlessContext, type Context } from "../../../lib/trpc"
import { createServerRouter } from "../../../../server/router"
import { configureUpdates } from "../../../lib/updates/service"
import { createUpdatesHandler } from "../../../../server/updates-http"
import type { DeviceRole } from "../../../../shared/device-roles"

const root = process.env.E2E_ROOT!
const token = process.env.E2E_TOKEN!
const serverVersion = process.env.E2E_SERVER_VERSION ?? "0.0.114"
configureUpdates({ root, serverVersion })

const none: DeviceRole = { preset: "custom", permissions: { areas: { chats: "none", projects: "none", terminal: "none", files: "none", hub: "none", personal: "none", team: "none", settings: "none", devices: "none", mac: "none", vault: "none" }, fileScope: "projects" } }
const ctx: Context = { ...createHeadlessContext("e2e"), identity: { kind: "device", deviceId: "e2e-device" }, deviceRole: () => none }
const router = createServerRouter({ registry: { roleOf: () => null } as never, health: () => ({}) as never, events: {} as never }) as never as { createCaller: (c: Context) => { updates: { latest: (input: unknown) => Promise<unknown> } } }
const caller = router.createCaller(ctx).updates
const updates = createUpdatesHandler({ root, log: () => {} })

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x")
  if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401, { "Content-Type": "application/json" }); res.end('{"error":"unauthorized"}'); return }
  if (url.pathname === "/trpc/updates.latest") {
    void caller.latest(JSON.parse(url.searchParams.get("input") ?? "{}")).then(
      (data) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ result: { data } })) },
      (error: Error) => { res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: error.message })) },
    )
    return
  }
  if (url.pathname.startsWith("/updates/")) {
    res.on("finish", () => console.log(JSON.stringify({ request: `${req.method} ${url.pathname}`, range: req.headers.range ?? null, status: res.statusCode })))
    void updates(req, res, url.pathname)
    return
  }
  res.writeHead(404); res.end()
})
server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ listening: (server.address() as { port: number }).port })))
