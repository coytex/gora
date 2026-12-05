import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PreviewControl, PreviewControlError } from "../control"

type Handler = (params: any) => any
function fakeCdp(handlers: Record<string, Handler> = {}) {
  const sent: { method: string; params: any }[] = []
  const cdp = vi.fn(async (method: string, params: any = {}) => {
    sent.push({ method, params })
    const handler = handlers[method]
    return handler ? handler(params) : {}
  })
  return { cdp, sent }
}
const clean = (raw: string) => raw.replace("http://127.0.0.1:41234", "http://localhost:5173")

const ax = (nodeId: string, role: string, name: string, extra: Record<string, unknown> = {}) => ({
  nodeId, ignored: false, role: { value: role }, name: { value: name }, backendDOMNodeId: Number(nodeId) + 100, ...extra,
})

const tree = {
  nodes: [
    ax("1", "RootWebArea", "Shop"),
    ax("2", "heading", "Cart", { properties: [{ name: "level", value: { value: 1 } }] }),
    ax("3", "link", "Checkout http://127.0.0.1:41234/pay?token=abc", { childIds: ["4"] }),
    ax("4", "StaticText", "Checkout", { parentId: "3" }),
    ax("5", "textbox", "Email", { value: { value: "owner@example.com" } }),
    ax("6", "button", "Pay", { properties: [{ name: "disabled", value: { value: true } }] }),
    ax("7", "StaticText", "Free paragraph of text", { parentId: "1" }),
    { ...ax("8", "button", "Hidden"), ignored: true },
    ax("9", "generic", ""),
  ],
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("PreviewControl.snapshot", () => {
  it("lists interactive nodes and headings as ref lines, drops ignored nodes and text already in a link", async () => {
    const { cdp } = fakeCdp({ "Accessibility.getFullAXTree": () => tree })
    const snapshot = await new PreviewControl(cdp, clean).snapshot()
    expect(snapshot.lines).toEqual([
      'ref_1 heading "Cart" [level 1]',
      'ref_2 link "Checkout http://localhost:5173/pay?token=abc"',
      'ref_3 textbox "Email"',
      'ref_4 button "Pay" [disabled]',
      'ref_5 StaticText "Free paragraph of text"',
    ])
    expect(snapshot.truncated).toBe(false)
  })

  it("never reads back what a text field holds", async () => {
    const { cdp } = fakeCdp({ "Accessibility.getFullAXTree": () => tree })
    const snapshot = await new PreviewControl(cdp, clean).snapshot()
    expect(snapshot.lines.join("\n")).not.toContain("owner@example.com")
  })

  it("stops at 400 nodes and says so", async () => {
    const nodes = Array.from({ length: 450 }, (_, i) => ax(String(i + 1), "button", `B${i}`))
    const { cdp } = fakeCdp({ "Accessibility.getFullAXTree": () => ({ nodes }) })
    const snapshot = await new PreviewControl(cdp, clean).snapshot()
    expect(snapshot.nodes).toBe(400)
    expect(snapshot.truncated).toBe(true)
  })
})

describe("PreviewControl actions", () => {
  const box = (x: number, y: number, w: number, h: number) => ({ quads: [[x, y, x + w, y, x + w, y + h, x, y + h]] })

  it("clicks the centre of the element behind a ref, as a real mouse", async () => {
    const { cdp, sent } = fakeCdp({ "Accessibility.getFullAXTree": () => tree, "DOM.getContentQuads": () => box(100, 200, 40, 20) })
    const control = new PreviewControl(cdp, clean)
    await control.snapshot()
    await control.click({ ref: "ref_4" })
    const mouse = sent.filter((c) => c.method === "Input.dispatchMouseEvent").map((c) => [c.params.type, c.params.x, c.params.y])
    expect(mouse).toEqual([["mouseMoved", 120, 210], ["mousePressed", 120, 210], ["mouseReleased", 120, 210]])
    expect(sent.find((c) => c.method === "DOM.getContentQuads")?.params).toEqual({ backendNodeId: 106 })
    expect(sent.some((c) => c.method === "DOM.scrollIntoViewIfNeeded")).toBe(true)
  })

  it("resolves a selector through the document", async () => {
    const { cdp, sent } = fakeCdp({
      "DOM.getDocument": () => ({ root: { nodeId: 1 } }),
      "DOM.querySelector": () => ({ nodeId: 42 }),
      "DOM.getContentQuads": () => box(0, 0, 10, 10),
    })
    await new PreviewControl(cdp, clean).click({ selector: "#go" })
    expect(sent.find((c) => c.method === "DOM.querySelector")?.params).toEqual({ nodeId: 1, selector: "#go" })
    expect(sent.find((c) => c.method === "DOM.getContentQuads")?.params).toEqual({ nodeId: 42 })
  })

  it("refuses an unknown or stale ref and a selector that matches nothing", async () => {
    const { cdp } = fakeCdp({ "DOM.getDocument": () => ({ root: { nodeId: 1 } }), "DOM.querySelector": () => ({ nodeId: 0 }) })
    const control = new PreviewControl(cdp, clean)
    await expect(control.click({ ref: "ref_9" })).rejects.toMatchObject({ code: "PREVIEW_STALE_REF" })
    await expect(control.click({ selector: ".none" })).rejects.toMatchObject({ code: "PREVIEW_NO_TARGET" })
    // a navigation drops every ref
    const withTree = fakeCdp({ "Accessibility.getFullAXTree": () => tree })
    const other = new PreviewControl(withTree.cdp, clean)
    await other.snapshot()
    other.resetRefs()
    await expect(other.click({ ref: "ref_1" })).rejects.toBeInstanceOf(PreviewControlError)
  })

  it("types into a text field: focuses, replaces, inserts, optionally presses Enter", async () => {
    const { cdp, sent } = fakeCdp({
      "Accessibility.getFullAXTree": () => tree,
      "DOM.resolveNode": () => ({ object: { objectId: "obj-1" } }),
      "Runtime.callFunctionOn": (p) => (p.returnByValue ? { result: { value: "input" } } : {}),
    })
    const control = new PreviewControl(cdp, clean)
    await control.snapshot()
    await control.type({ ref: "ref_3" }, "hello", true)
    const methods = sent.map((c) => c.method)
    expect(methods).toEqual(expect.arrayContaining(["DOM.focus", "Input.insertText"]))
    expect(sent.find((c) => c.method === "Input.insertText")?.params).toEqual({ text: "hello" })
    expect(sent.filter((c) => c.method === "Input.dispatchKeyEvent").map((c) => c.params.type)).toEqual(["keyDown", "keyUp"])
    expect(methods.indexOf("DOM.focus")).toBeLessThan(methods.indexOf("Input.insertText"))
  })

  it("refuses a password field and an element that takes no text, typing nothing", async () => {
    for (const [kind, code] of [["password", "PREVIEW_PASSWORD_FIELD"], ["", "PREVIEW_NO_TARGET"]] as const) {
      const { cdp, sent } = fakeCdp({
        "Accessibility.getFullAXTree": () => tree,
        "DOM.resolveNode": () => ({ object: { objectId: "obj-1" } }),
        "Runtime.callFunctionOn": () => ({ result: { value: kind } }),
      })
      const control = new PreviewControl(cdp, clean)
      await control.snapshot()
      await expect(control.type({ ref: "ref_3" }, "secret", false)).rejects.toMatchObject({ code })
      expect(sent.some((c) => c.method === "Input.insertText")).toBe(false)
    }
  })

  it("highlights with the Overlay domain and hides the frame after the time is up", async () => {
    const { cdp, sent } = fakeCdp({ "DOM.getDocument": () => ({ root: { nodeId: 1 } }), "DOM.querySelector": () => ({ nodeId: 9 }), "DOM.getContentQuads": () => box(0, 0, 50, 50) })
    const control = new PreviewControl(cdp, clean)
    await control.highlight({ selector: "h1" }, 5000)
    expect(sent.find((c) => c.method === "Overlay.highlightNode")?.params).toMatchObject({ nodeId: 9, highlightConfig: { showInfo: true } })
    expect(sent.some((c) => c.method === "Overlay.hideHighlight")).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(sent.some((c) => c.method === "Overlay.hideHighlight")).toBe(true)
  })

  it("runs no code of its own: the only evaluated expression is a fixed read of the page's address, title and state", async () => {
    const { cdp, sent } = fakeCdp({ "Runtime.evaluate": () => ({ result: { value: JSON.stringify({ href: "http://x/", title: "T", readyState: "complete" }) } }) })
    expect(await new PreviewControl(cdp, clean).pageInfo()).toEqual({ href: "http://x/", title: "T", readyState: "complete" })
    expect(sent[0].params.expression).toContain("location.href")
  })
})
