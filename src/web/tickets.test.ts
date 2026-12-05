// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { installAssetBridge } from "./assets"
import { TicketClient } from "./tickets"

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })

describe("TicketClient", () => {
  it("mints a read ticket once and appends it to server paths", async () => {
    const fetchImpl = vi.fn(async () => ok({ ticket: "T1", expiresAt: 1 }))
    const client = new TicketClient({ fetch: fetchImpl, win: window as never })
    expect(client.readTicketNow()).toBeNull()
    expect(client.withTicket("/assets/abc")).toBe("/assets/abc")
    expect(await client.readTicket()).toBe("T1")
    expect(await client.readTicket()).toBe("T1")
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl).toHaveBeenCalledWith("/tickets", expect.objectContaining({ method: "POST", body: JSON.stringify({ kind: "read" }) }))
    expect(client.withTicket("/assets/abc")).toBe("/assets/abc?gt=T1")
    expect(client.withTicket("/files/raw?path=a%2Fb")).toBe("/files/raw?path=a%2Fb&gt=T1")
    client.dispose()
  })

  it("asks for a preview mount of one port", async () => {
    const fetchImpl = vi.fn(async (_path: string, init?: RequestInit) => ok({ ticket: "T2", mount: "/preview-t/T2/3000", expiresAt: 5, echoed: JSON.parse(String(init?.body)) }))
    const client = new TicketClient({ fetch: fetchImpl })
    expect(await client.previewTicket(3000)).toEqual({ ticket: "T2", mount: "/preview-t/T2/3000", expiresAt: 5 })
    expect(JSON.parse(String((fetchImpl.mock.calls[0]![1] as RequestInit).body))).toEqual({ kind: "preview", port: 3000 })
  })

  it("a refused mint is an error, not a silent empty ticket", async () => {
    const client = new TicketClient({ fetch: async () => new Response("{}", { status: 403 }) })
    await expect(client.readTicket()).rejects.toThrow("tickets 403")
    expect(client.readTicketNow()).toBeNull()
  })
})

describe("asset bridge with tickets", () => {
  it("points an <img> straight at /assets/<id>?gt=<ticket>, with no fetch and no blob", () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const tickets = { readTicketNow: () => "TK", withTicket: (path: string, t?: string | null) => `${path}?gt=${t}`, renewRead: async () => "TK2" }
    const uninstall = installAssetBridge({ getLogin: () => null, fetchImpl, win: window as never, tickets })
    const img = document.createElement("img")
    img.setAttribute("src", "gora-asset://abcdef123456")
    expect(img.getAttribute("src")).toBe("/assets/abcdef123456?gt=TK")
    const video = document.createElement("video")
    video.src = "gora-asset://files/raw?path=lib%2Fclip.mp4"
    expect(video.getAttribute("src")).toBe("/files/raw?path=lib%2Fclip.mp4?gt=TK".replace("?gt=TK", "") + "?gt=TK")
    expect(fetchImpl).not.toHaveBeenCalled()
    uninstall()
  })

  it("renews the ticket once when the element reports an error and moves the element to the new one", async () => {
    const tickets = { readTicketNow: () => "OLD", withTicket: (path: string, t?: string | null) => `${path}?gt=${t}`, renewRead: vi.fn(async () => "NEW") }
    const uninstall = installAssetBridge({ getLogin: () => null, fetchImpl: vi.fn() as never, win: window as never, tickets })
    const img = document.createElement("img")
    img.setAttribute("src", "gora-asset://abcdef123456")
    img.dispatchEvent(new Event("error"))
    await vi.waitFor(() => expect(img.getAttribute("src")).toBe("/assets/abcdef123456?gt=NEW"))
    expect(tickets.renewRead).toHaveBeenCalledTimes(1)
    uninstall()
  })
})
