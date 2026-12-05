// @vitest-environment jsdom
import { createRef } from "react"
import { createRoot } from "react-dom/client"
import { act } from "react"
import { describe, expect, it, vi } from "vitest"
import { PREVIEW_STATUS_REFUSED, PREVIEW_STATUS_UNAVAILABLE } from "../../shared/preview-proxy"
import { PREVIEW_FRAME_SANDBOX, statusTextOf, Webview, type WebviewElement } from "./web-frame"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("statusTextOf", () => {
  it("tells the server's own refusals from the app's", () => {
    expect(statusTextOf(502, "upstream_unavailable")).toBe(PREVIEW_STATUS_UNAVAILABLE)
    expect(statusTextOf(403, "reserved")).toBe(PREVIEW_STATUS_REFUSED)
    expect(statusTextOf(403, "not-project")).toBe(PREVIEW_STATUS_REFUSED)
    expect(statusTextOf(502, null)).toBe("")
    expect(statusTextOf(200, null)).toBe("")
  })
})

describe("the sandboxed preview frame", () => {
  it("never lets the page share Gora's origin and sends no referrer", () => {
    expect(PREVIEW_FRAME_SANDBOX.split(" ")).not.toContain("allow-same-origin")
    expect(PREVIEW_FRAME_SANDBOX.split(" ")).not.toContain("allow-top-navigation")
    expect(PREVIEW_FRAME_SANDBOX.split(" ")).toContain("allow-scripts")
  })

  it("loads the address, answers like the webview, and reports a port nobody listens on", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    const ref = createRef<WebviewElement>()
    const fetchMock = vi.fn(async () => new Response("<p>down</p>", { status: 502, headers: { "x-gora-preview-error": "upstream_unavailable" } }))
    vi.stubGlobal("fetch", fetchMock)
    await act(async () => {
      root.render(<Webview ref={ref} src="http://localhost/preview-t/TK/3000/" partition="p" className="x" />)
    })
    const frame = container.querySelector("iframe")!
    expect(frame.getAttribute("sandbox")).toBe(PREVIEW_FRAME_SANDBOX)
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer")
    expect(frame.getAttribute("src")).toBe("http://localhost/preview-t/TK/3000/")
    expect(ref.current!.getURL()).toBe("http://localhost/preview-t/TK/3000/")
    expect(ref.current!.canGoBack()).toBe(false)
    const events: string[] = []
    let status = ""
    frame.addEventListener("did-start-loading", () => events.push("start"))
    frame.addEventListener("did-navigate", (event) => { events.push("navigate"); status = (event as unknown as { httpStatusText: string }).httpStatusText })
    frame.addEventListener("did-stop-loading", () => events.push("stop"))
    await act(async () => {
      ref.current!.reload()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    frame.dispatchEvent(new Event("load"))
    expect(events).toContain("start")
    expect(events).toContain("navigate")
    expect(status).toBe(PREVIEW_STATUS_UNAVAILABLE)
    // The probe sends no credentials of its own: the ticket in the path is the only credential.
    expect(fetchMock).toHaveBeenCalledWith("http://localhost/preview-t/TK/3000/", expect.objectContaining({ credentials: "omit" }))
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })
})
