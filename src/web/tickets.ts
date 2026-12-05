/**
 * The page's tickets (server side: src/server/web-tickets.ts).
 *
 * `read`: one ticket for the whole page, appended as `?gt=` to `/assets/*` and `/files/raw|thumb|zip` URLs, so an `<img>`,
 * `<video>` (with Range) or a download link works without the device token in the URL. The server returns the SAME value
 * while it is alive, so the URLs already in the page stay valid when the page renews (every 20 minutes and whenever the tab
 * comes back).
 * `preview`: the mount of one dev-server port for the sandboxed preview frame.
 */
import { webFetch } from "./fetch"

export const READ_TICKET_PARAM = "gt"
const RENEW_MS = 20 * 60_000

export interface PreviewTicket {
  ticket: string
  mount: string
  expiresAt: number
}

export interface TicketClientOptions {
  fetch?: (path: string, init?: RequestInit) => Promise<Response>
  win?: Window & typeof globalThis
}

export class TicketClient {
  private read: string | null = null
  private pending: Promise<string> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly doFetch: (path: string, init?: RequestInit) => Promise<Response>

  constructor(private readonly options: TicketClientOptions = {}) {
    this.doFetch = options.fetch ?? ((path, init) => webFetch(path, init))
  }

  private async mint(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await this.doFetch("/tickets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    if (!response.ok) throw new Error(`tickets ${response.status}`)
    return (await response.json()) as Record<string, unknown>
  }

  /** The read ticket (minted on first use, then renewed in the background). */
  readTicket(): Promise<string> {
    if (this.read) return Promise.resolve(this.read)
    this.pending ??= this.mint({ kind: "read" }).then(
      (body) => {
        this.read = String(body.ticket)
        this.pending = null
        this.startRenewing()
        return this.read
      },
      (error) => {
        this.pending = null
        throw error
      },
    )
    return this.pending
  }

  /** The ticket if it has been minted already (page elements need an answer at once). */
  readTicketNow(): string | null {
    return this.read
  }

  /** Mint again now (an element reported 401: the ticket aged out while the page slept). Resolves with the current value. */
  async renewRead(): Promise<string> {
    const body = await this.mint({ kind: "read" })
    this.read = String(body.ticket)
    return this.read
  }

  private startRenewing(): void {
    if (this.timer) return
    const win = this.options.win ?? window
    this.timer = setInterval(() => void this.renewRead().catch(() => {}), RENEW_MS)
    win.document.addEventListener("visibilitychange", () => {
      if (win.document.visibilityState === "visible") void this.renewRead().catch(() => {})
    })
  }

  /** `path` (a server path with an optional query) with the read ticket; the plain path while there is none yet. */
  withTicket(path: string, ticket = this.read): string {
    if (!ticket) return path
    return `${path}${path.includes("?") ? "&" : "?"}${READ_TICKET_PARAM}=${encodeURIComponent(ticket)}`
  }

  async previewTicket(port: number): Promise<PreviewTicket> {
    const body = await this.mint({ kind: "preview", port })
    return { ticket: String(body.ticket), mount: String(body.mount), expiresAt: Number(body.expiresAt) }
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}

let shared: TicketClient | null = null
export function tickets(): TicketClient {
  return (shared ??= new TicketClient())
}
export function resetTicketsForTests(): void {
  shared?.dispose()
  shared = null
}
