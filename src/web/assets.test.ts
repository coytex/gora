// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { installAssetBridge, mapAssetUrl } from "./assets"
import type { WebLogin } from "./session"

const login: WebLogin = { token: "tok", deviceId: null, serverId: "s", profileId: "p", protocolVersion: 1 }

describe("mapAssetUrl", () => {
  it("maps an asset id to /assets/<id>", () => {
    expect(mapAssetUrl("gora-asset://AbCdEf12345678")).toBe("/assets/abcdef12345678")
  })
  it("maps the file manager's raw and thumb URLs", () => {
    expect(mapAssetUrl("gora-asset://files/raw?path=root%2Fa%20b.png&v=3")).toBe("/files/raw?path=root%2Fa+b.png")
    expect(mapAssetUrl("gora-asset://files/thumb?path=r%2Fa.png&size=256")).toBe("/files/thumb?path=r%2Fa.png&size=256")
    expect(mapAssetUrl("gora-asset://files/thumb?path=r%2Fa.png&size=../x")).toBe("/files/thumb?path=r%2Fa.png")
  })
  it("rejects anything else", () => {
    expect(mapAssetUrl("https://example.com/a")).toBeNull()
    expect(mapAssetUrl("gora-asset://x")).toBeNull()
    expect(mapAssetUrl("gora-asset://files/other?path=a")).toBeNull()
    expect(mapAssetUrl("gora-asset://files/raw")).toBeNull()
  })
})

describe("installAssetBridge", () => {
  it("fetches gora-asset:// with the token and leaves other URLs alone", async () => {
    const calls: Array<{ url: string; auth: string | null }> = []
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") })
      return new Response("x")
    }) as unknown as typeof fetch
    const win = window as never
    const original = window.fetch
    const uninstall = installAssetBridge({ getLogin: () => login, fetchImpl, win })
    await window.fetch("gora-asset://abcdef123456")
    await window.fetch("https://example.com/y")
    uninstall()
    expect(calls[0]).toEqual({ url: "/assets/abcdef123456", auth: "Bearer tok" })
    expect(calls[1]!.url).toBe("https://example.com/y")
    expect(window.fetch).toBe(original)
  })

  it("points an <img> at a blob URL once the authenticated fetch finished", async () => {
    const created: string[] = []
    const win = window as unknown as { URL: typeof URL }
    const originalCreate = win.URL.createObjectURL
    win.URL.createObjectURL = () => {
      created.push("blob:fake")
      return "blob:fake"
    }
    const fetchImpl = vi.fn(async () => new Response("png")) as unknown as typeof fetch
    const uninstall = installAssetBridge({ getLogin: () => login, fetchImpl, win: window as never })
    const img = document.createElement("img")
    img.setAttribute("src", "gora-asset://abcdef123456")
    await vi.waitFor(() => expect(img.getAttribute("src")).toBe("blob:fake"))
    const plain = document.createElement("img")
    plain.setAttribute("src", "https://example.com/p.png")
    expect(plain.getAttribute("src")).toBe("https://example.com/p.png")
    uninstall()
    win.URL.createObjectURL = originalCreate
    expect(created).toHaveLength(1)
  })
})
