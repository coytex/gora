/**
 * Short-lived tickets for what a browser cannot send a header for (web version, files stream).
 *
 * A page element (`<img>`, `<video>`, an `<a download>`, an `<iframe>`) cannot add `Authorization: Bearer`. Instead of
 * putting the device token in a URL, the page asks `POST /tickets` (authenticated normally) for a ticket and puts THAT in
 * the URL. Two kinds, each good for one thing only:
 *
 *   read     `?gt=<ticket>` on GET/HEAD of `/assets/*` and `/files/raw|thumb|zip` (Range works: it is the normal
 *            handler). Sliding one hour, absolute twelve hours; one ticket per device, so the URLs of a page stay
 *            stable while the ticket is renewed.
 *   preview  `/preview-t/<ticket>/<port>/...` is the dev-server proxy of `/preview/<port>/...` for a sandboxed iframe
 *            that has no token at all. Sliding ten minutes (every request of the page, HMR socket included, renews it),
 *            absolute twelve hours; one ticket per device and port. HTML links the proxy rewrites point back under the
 *            same mount, so the page keeps working without ever holding the device token.
 *
 * A ticket stands for its device, not for a copy of its rights: every use looks the device up again, so a revoked or
 * disabled device, or a role change, applies to the very next request. Tickets live in memory (a restart drops them;
 * the page asks again). Lookup is by the SHA-256 of a ticket; the plaintext is also held in memory so a renewal can hand
 * back the same value. A device holds at most MAX_PER_DEVICE tickets (its oldest is dropped), and a preview ticket is only
 * minted for a port the preview would open.
 */
import { createHash, randomBytes } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { decideDeviceHttpPath } from "../shared/device-roles"
import { PREVIEW_MAX_PORT, PREVIEW_MIN_PORT } from "../shared/preview-proxy"
import type { DeviceRecord, DeviceRegistry } from "./auth"

export const TICKETS_PATH = "/tickets"
export const PREVIEW_TICKET_PREFIX = "/preview-t"
export const READ_TICKET_PARAM = "gt"

const MINUTE = 60_000
const READ_SLIDING_MS = 60 * MINUTE
const PREVIEW_SLIDING_MS = 10 * MINUTE
const ABSOLUTE_MS = 12 * 60 * MINUTE
const MAX_TICKETS = 4096
const MAX_PER_DEVICE = 64
const MAX_JSON_BYTES = 4096

export type TicketKind = "read" | "preview"

interface TicketEntry {
  deviceId: string
  kind: TicketKind
  port: number | null
  createdAt: number
  expiresAt: number
}

export interface TicketDevice {
  device: DeviceRecord
  /** preview tickets: where the page lives, so the proxy writes its links under it. */
  mount: string | null
}

export interface WebTicketsOptions {
  registry: Pick<DeviceRegistry, "roleOf" | "get">
  /** Whether the preview would open this port; a preview ticket is refused for any other. Without it any valid port passes. */
  portAllowed?: (port: number) => Promise<boolean>
  now?: () => number
  log?: (message: string) => void
}

export interface WebTickets {
  /** `POST /tickets` for an already authenticated device. */
  mint(req: IncomingMessage, res: ServerResponse, device: DeviceRecord): Promise<void>
  /**
   * First thing a request goes through: a `/preview-t/<ticket>/<port>/...` URL becomes `/preview/<port>/...` and a
   * `?gt=` read ticket is taken off the URL. What the ticket stands for is remembered for `deviceOf`.
   */
  prepare(req: IncomingMessage): void
  /** The device a prepared request is made by, or null (no valid ticket). */
  deviceOf(req: IncomingMessage): DeviceRecord | null
  /** The mount of a prepared preview request (`/preview-t/<ticket>/<port>`), or null. */
  mountOf(req: IncomingMessage): string | null
  size(): number
}

const hash = (ticket: string): string => createHash("sha256").update(ticket).digest("hex")

const READ_PATH = /^\/(?:assets\/[^/]+|files\/(?:raw|thumb|zip))$/

/** The `mountOf` of a request that did not come through a ticket: the proxy then uses `/preview/<port>`. */
const prepared = new WeakMap<IncomingMessage, TicketDevice>()

/** The mount of a preview request that came in through a ticket URL (read by `./preview-http.ts`). */
export function previewMountOf(req: IncomingMessage): string | null {
  return prepared.get(req)?.mount ?? null
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store" })
  res.end(payload)
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).length
    if (total > MAX_JSON_BYTES) throw new Error("too large")
    chunks.push(chunk as Buffer)
  }
  if (total === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

export function createWebTickets(options: WebTicketsOptions): WebTickets {
  const now = options.now ?? Date.now
  const tickets = new Map<string, TicketEntry>()
  /** The ticket each (device, kind, port) is already holding, so a renewal returns the same value. */
  const byOwner = new Map<string, string>()
  const secrets = new Map<string, string>()

  const ownerKey = (deviceId: string, kind: TicketKind, port: number | null) => `${deviceId}|${kind}|${port ?? ""}`

  const prune = () => {
    const t = now()
    for (const [key, entry] of tickets) {
      if (entry.expiresAt <= t) {
        tickets.delete(key)
        const owner = ownerKey(entry.deviceId, entry.kind, entry.port)
        if (byOwner.get(owner) === key) byOwner.delete(owner)
        secrets.delete(owner)
      }
    }
  }

  const live = (key: string): TicketEntry | null => {
    const entry = tickets.get(key)
    if (!entry) return null
    const t = now()
    if (entry.expiresAt <= t) return null
    return entry
  }

  const slide = (entry: TicketEntry): void => {
    const sliding = entry.kind === "read" ? READ_SLIDING_MS : PREVIEW_SLIDING_MS
    entry.expiresAt = Math.min(Math.max(entry.expiresAt, now() + sliding), entry.createdAt + ABSOLUTE_MS)
  }

  const deviceFor = (deviceId: string): DeviceRecord | null => {
    // roleOf is null for a revoked or disabled device: its tickets die with it.
    const role = options.registry.roleOf(deviceId)
    if (!role) return null
    const record = options.registry.get(deviceId)
    return record ? { ...record, role } : null
  }

  const issue = (deviceId: string, kind: TicketKind, port: number | null): { ticket: string; expiresAt: number } => {
    const owner = ownerKey(deviceId, kind, port)
    const existingKey = byOwner.get(owner)
    const existing = existingKey ? live(existingKey) : null
    if (existingKey && existing) {
      slide(existing)
      return { ticket: secrets.get(owner)!, expiresAt: existing.expiresAt }
    }
    prune()
    const mine = [...tickets].filter(([, entry]) => entry.deviceId === deviceId).sort((a, b) => a[1].createdAt - b[1].createdAt)
    while (mine.length >= MAX_PER_DEVICE) {
      // Oldest first: a device that keeps minting only ever evicts its own tickets.
      const [oldKey, old] = mine.shift()!
      const oldOwner = ownerKey(old.deviceId, old.kind, old.port)
      tickets.delete(oldKey)
      if (byOwner.get(oldOwner) === oldKey) byOwner.delete(oldOwner)
      secrets.delete(oldOwner)
    }
    if (tickets.size >= MAX_TICKETS) throw new Error("too many tickets")
    const ticket = randomBytes(32).toString("base64url")
    const entry: TicketEntry = { deviceId, kind, port, createdAt: now(), expiresAt: now() + (kind === "read" ? READ_SLIDING_MS : PREVIEW_SLIDING_MS) }
    const key = hash(ticket)
    tickets.set(key, entry)
    byOwner.set(owner, key)
    secrets.set(owner, ticket)
    return { ticket, expiresAt: entry.expiresAt }
  }

  const use = (ticket: string, kind: TicketKind, port: number | null): TicketDevice | null => {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) return null
    const entry = live(hash(ticket))
    if (!entry || entry.kind !== kind || entry.port !== port) return null
    const device = deviceFor(entry.deviceId)
    if (!device) return null
    slide(entry)
    return { device, mount: null }
  }

  return {
    async mint(req, res, device) {
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST")
        sendJson(res, 405, { error: "method_not_allowed" })
        return
      }
      let body: { kind?: unknown; port?: unknown }
      try {
        body = (await readBody(req)) as typeof body
      } catch {
        sendJson(res, 400, { error: "invalid_json" })
        return
      }
      const kind = body.kind
      if (kind !== "read" && kind !== "preview") {
        sendJson(res, 400, { error: "invalid_kind" })
        return
      }
      let port: number | null = null
      if (kind === "preview") {
        port = typeof body.port === "number" ? body.port : Number.NaN
        if (!Number.isInteger(port) || port < PREVIEW_MIN_PORT || port > PREVIEW_MAX_PORT) {
          sendJson(res, 400, { error: "invalid_port" })
          return
        }
      }
      if (kind === "preview" && options.portAllowed && !(await options.portAllowed(port!).catch(() => false))) {
        sendJson(res, 403, { error: "port_not_allowed" })
        return
      }
      // The ticket never opens more than the device does: refuse early what its role would refuse at use.
      const allowed = kind === "preview"
        ? decideDeviceHttpPath(device.role, "/preview", "GET").allowed
        : decideDeviceHttpPath(device.role, "/assets", "GET").allowed || decideDeviceHttpPath(device.role, "/files", "GET").allowed
      if (!allowed) {
        sendJson(res, 403, { error: "forbidden" })
        return
      }
      try {
        const issued = issue(device.id, kind, port)
        sendJson(res, 200, { ticket: issued.ticket, expiresAt: issued.expiresAt, ...(kind === "preview" ? { mount: `${PREVIEW_TICKET_PREFIX}/${issued.ticket}/${port}` } : {}) })
      } catch (error) {
        options.log?.(`[server] ticket: ${error instanceof Error ? error.message : String(error)}`)
        sendJson(res, 503, { error: "unavailable" })
      }
    },

    prepare(req) {
      const url = req.url ?? "/"
      let parsed: URL
      try {
        parsed = new URL(url, "http://localhost")
      } catch {
        return
      }
      const path = parsed.pathname
      if (path.startsWith(`${PREVIEW_TICKET_PREFIX}/`)) {
        const match = /^\/preview-t\/([^/]+)\/(\d{1,5})(\/.*)?$/.exec(path)
        // Whatever the ticket says, the request goes on as /preview/<port> and fails normally (401) without a device.
        if (!match) return
        const port = Number(match[2])
        const found = use(match[1]!, "preview", port)
        req.url = `/preview/${port}${match[3] ?? ""}${parsed.search}`
        if (found) prepared.set(req, { device: found.device, mount: `${PREVIEW_TICKET_PREFIX}/${match[1]}/${port}` })
        return
      }
      const method = req.method ?? "GET"
      // Only a ticketed read leaves its URL changed; every other request (a dev server's own `?gt=`) stays byte for byte.
      if (!((method === "GET" || method === "HEAD") && READ_PATH.test(path))) return
      const ticket = parsed.searchParams.get(READ_TICKET_PARAM)
      if (ticket === null) return
      // The ticket comes off the URL: handlers and logs never see it.
      parsed.searchParams.delete(READ_TICKET_PARAM)
      req.url = `${path}${parsed.search}`
      const found = use(ticket, "read", null)
      if (found) prepared.set(req, found)
    },

    deviceOf(req) {
      return prepared.get(req)?.device ?? null
    },

    mountOf(req) {
      return prepared.get(req)?.mount ?? null
    },

    size() {
      return tickets.size
    },
  }
}
