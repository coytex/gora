import { EventEmitter } from "node:events"
import { describe, expect, it, vi } from "vitest"
import { PreviewHost, type GuestWebContents } from "../host"

function fakeWc() {
  const wc = new EventEmitter() as EventEmitter & Record<string, any>
  const sent: { method: string; params: any }[] = []
  const replies: Record<string, (params: any) => any> = {}
  wc.id = 3
  wc.isDestroyed = () => false
  wc.reload = vi.fn()
  wc.reloadIgnoringCache = vi.fn()
  wc.openDevTools = vi.fn()
  wc.session = { clearStorageData: vi.fn(async () => {}), clearCache: vi.fn(async () => {}) }
  const dbg = new EventEmitter() as EventEmitter & Record<string, any>
  let attached = false
  dbg.attach = () => { attached = true }
  dbg.detach = () => { attached = false }
  dbg.isAttached = () => attached
  dbg.sendCommand = async (method: string, params: any = {}) => { sent.push({ method, params }); return replies[method] ? replies[method](params) : {} }
  wc.debugger = dbg
  return { wc: wc as unknown as GuestWebContents & EventEmitter, sent, replies }
}

async function started() {
  const f = fakeWc()
  const host = new PreviewHost("chat-1", f.wc, true)
  host.setProxy("http://127.0.0.1:41234", 5300)
  await host.start()
  return { host, ...f }
}

describe("PreviewHost for agents", () => {
  it("reports the page as the logical address the agent knows, never the local proxy", async () => {
    const { host, replies } = await started()
    replies["Runtime.evaluate"] = () => ({ result: { value: JSON.stringify({ href: "http://127.0.0.1:41234/app?token=abc&x=1", title: "App at http://127.0.0.1:41234/", readyState: "complete" }) } })
    const info = await host.pageInfo()
    expect(info).toEqual({ url: "http://localhost:5300/app?token=***&x=1", title: "App at http://localhost:5300/", ready: true })
  })

  it("captures the viewport, a whole page, or an element's box, as PNG or JPEG", async () => {
    const { host, sent, replies } = await started()
    replies["Page.captureScreenshot"] = () => ({ data: "QUJD" })
    expect(await host.capture({})).toEqual({ data: "QUJD", format: "png" })
    expect(sent.at(-1)!.params).toMatchObject({ format: "png", captureBeyondViewport: false })
    await host.capture({ full: true })
    expect(sent.at(-1)!.params.captureBeyondViewport).toBe(true)
    await host.capture({ clip: { x: 1, y: 2, width: 30, height: 40 }, format: "jpeg" })
    expect(sent.at(-1)!.params).toMatchObject({ format: "jpeg", quality: 70, clip: { x: 1, y: 2, width: 30, height: 40, scale: 1 } })
  })

  it("a new page drops the refs of the old one", async () => {
    const { host, wc, replies } = await started()
    replies["Accessibility.getFullAXTree"] = () => ({ nodes: [{ nodeId: "1", ignored: false, role: { value: "button" }, name: { value: "Go" }, backendDOMNodeId: 11 }] })
    expect((await host.control.snapshot()).lines).toEqual(['ref_1 button "Go"'])
    wc.emit("did-start-navigation", {}, "http://127.0.0.1:41234/next", false, true)
    await expect(host.control.click({ ref: "ref_1" })).rejects.toMatchObject({ code: "PREVIEW_STALE_REF" })
  })

  it("keeps the viewport it applied, so an agent can build on it", async () => {
    const { host } = await started()
    expect(host.currentViewport().preset).toBe("auto")
    const { withPreset, DEFAULT_VIEWPORT } = await import("../../../../shared/preview-viewport")
    await host.setViewport(withPreset(DEFAULT_VIEWPORT, "tablet"))
    expect(host.currentViewport().preset).toBe("tablet")
  })
})
