// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fixtureMedia, loadFixtures } from "../../../../../shared/design-canvas/__tests__/fixtures"
import type { Board } from "../../../../../shared/design-canvas/model"
import { nodeToHtml, renderBoard, type RNode } from "../../../../../shared/design-canvas/render"
import { CanvasEditorView, type CanvasEditorViewProps } from "./canvas-editor-view"
import { RNodeView, reactAttrName } from "./rnode-react"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fx = loadFixtures()
const opts = { doc: fx.doc, media: fixtureMedia }

interface Sig { tag: string; attrs: Record<string, string>; style: Record<string, string>; kids: Array<Sig | string> }
function signature(el: Element): Sig {
  const style: Record<string, string> = {}
  const s = (el as HTMLElement).style
  for (let i = 0; i < s.length; i++) style[s[i]!] = s.getPropertyValue(s[i]!)
  const attrs: Record<string, string> = {}
  for (const a of Array.from(el.attributes)) if (a.name !== "style") attrs[a.name] = a.value
  const kids = Array.from(el.childNodes).flatMap((c): Array<Sig | string> => (c.nodeType === 3 ? [c.textContent ?? ""] : c.nodeType === 1 ? [signature(c as Element)] : []))
  return { tag: el.tagName.toLowerCase(), attrs, style, kids }
}
const parse = (html: string): Element => { const d = document.createElement("div"); d.innerHTML = html; return d.firstElementChild! }

describe("one tree, two drawings: the editor's React and the server's HTML", () => {
  it.each(["1:1", "2:1", "3:1", "4:1", "5:1"])("board %s gives the same DOM through React and through the HTML string", (id) => {
    const tree = renderBoard(fx.board(id), opts)
    const react = parse(renderToStaticMarkup(<RNodeView node={tree} />))
    const html = parse(nodeToHtml(tree))
    expect(signature(react)).toEqual(signature(html))
  })
  it("builds nothing the server would refuse: a hostile tree is cleaned the same way on both sides", () => {
    const hostile: RNode = { tag: "div", attrs: { "data-id": "x", onclick: "alert(1)", src: "javascript:1" }, style: { color: "red", "background-image": "url(https://evil/x)" }, children: ["<b>t</b>", { tag: "svg", attrs: { viewBox: "0 0 1 1", "stroke-width": "2", d: "javascript:1" }, children: [{ tag: "path", attrs: { d: "M0 0L1 1", "fill-rule": "evenodd" } }] }] }
    const react = renderToStaticMarkup(<RNodeView node={hostile} />)
    expect(react).not.toMatch(/onclick|evil|javascript/)
    expect(react).toContain("&lt;b&gt;")
    expect(signature(parse(react))).toEqual(signature(parse(nodeToHtml(hostile))))
  })
  it("attribute names are React's: stroke-width becomes strokeWidth, data-* stays", () => {
    expect(reactAttrName("stroke-width")).toBe("strokeWidth")
    expect(reactAttrName("stop-color")).toBe("stopColor")
    expect(reactAttrName("data-id")).toBe("data-id")
    expect(reactAttrName("viewBox")).toBe("viewBox")
  })
})

describe("the editor view", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  })
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

  const base = (over: Partial<CanvasEditorViewProps> = {}): CanvasEditorViewProps => ({
    doc: fx.doc, media: { "media/fixture-wide.png": fixtureMedia("media/fixture-wide.png")! }, fontCss: "", readOnly: false, dirty: new Set(), v1: new Set(),
    onEdit: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), canUndo: false, canRedo: false, onSave: vi.fn(), theme: "light", onTheme: vi.fn(), ...over,
  })
  const show = (props: CanvasEditorViewProps) => act(() => root.render(<CanvasEditorView {...props} />))
  const q = (sel: string) => host.querySelector(sel) as HTMLElement | null
  const all = (sel: string) => Array.from(host.querySelectorAll(sel)) as HTMLElement[]
  const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
  const pickBoard = (name: string) => click(all("[data-testid=canvas-board-chip]").find((e) => e.textContent === name)!)
  const setValue = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => act(() => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })

  it("draws the boards of the first page, with the layers and the board chips", () => {
    show(base())
    expect(all("[data-board-wrap]").map((e) => e.dataset.boardWrap)).toEqual(["1:1", "2:1", "3:1", "4:1", "5:1"])
    expect(all("[data-testid=canvas-board-chip]").map((e) => e.textContent)).toEqual(["F1 Basic", "F2 Auto-layout", "F3 Text", "F4 Fills", "F5 Vector and component"])
    expect(q("[data-id='2:18']")).not.toBeNull()
    expect(q("[data-id='I5:20;5:13']")).not.toBeNull()
    expect(q("[data-testid=canvas-panel]")!.textContent).toContain("Выберите элемент")
  })

  it("picking a layer fills the panel; a number field commits a change of that node", () => {
    const onEdit = vi.fn()
    show(base({ onEdit }))
    click(q("[data-layer-id='1:1']")!)
    click(all("[data-testid=canvas-layer]").find((e) => e.dataset.layerId === "1:2")!)
    expect(q("[data-testid=canvas-panel]")!.textContent).toContain("radius 12")
    const x = q("[data-testid='canvas-field-X']") as HTMLInputElement
    expect(x.value).toBe("20")
    setValue(x, "44")
    act(() => { x.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })) })
    expect(onEdit).toHaveBeenCalledTimes(1)
    const [id, board] = onEdit.mock.calls[0] as [string, Board]
    expect(id).toBe("1:1")
    expect(board.nodes.find((n) => n.id === "1:2")).toMatchObject({ x: 44, y: 20 })
  })

  it("text of an instance's child is edited into the instance's overrides", () => {
    const onEdit = vi.fn()
    show(base({ onEdit }))
    pickBoard("F5 Vector and component")
    click(all("[data-testid=canvas-layer]").find((e) => e.dataset.layerId === "I5:20;5:13")!)
    expect(q("[data-testid=canvas-panel]")!.textContent).toContain("переопределения")
    setValue(q("[data-testid='canvas-field-text']") as HTMLTextAreaElement, "Купить")
    const board = (onEdit.mock.calls.at(-1) as [string, Board])[1]
    expect(board.nodes.find((n) => n.id === "5:20")!.overrides!["5:13"]).toMatchObject({ characters: "Купить" })
    expect((q("[data-testid='canvas-field-X']") as HTMLInputElement).disabled).toBe(true)
  })

  it("a child of an auto-layout cannot be moved by number: x and y are disabled and say why", () => {
    show(base())
    pickBoard("F2 Auto-layout")
    click(all("[data-testid=canvas-layer]").find((e) => e.dataset.layerId === "2:3")!)
    expect((q("[data-testid='canvas-field-X']") as HTMLInputElement).disabled).toBe(true)
    expect(q("[data-testid=canvas-panel]")!.textContent).toContain("авто-раскладка")
    click(all("[data-testid=canvas-layer]").find((e) => e.dataset.layerId === "2:18")!)
    expect((q("[data-testid='canvas-field-X']") as HTMLInputElement).disabled).toBe(false) // an absolute child can be moved
  })

  it("read only: nothing can be edited and saving is off", () => {
    const onEdit = vi.fn()
    show(base({ readOnly: true, onEdit, dirty: new Set(["1:1"]) }))
    click(all("[data-testid=canvas-layer]").find((e) => e.dataset.layerId === "1:2")!)
    expect((q("[data-testid='canvas-field-X']") as HTMLInputElement).disabled).toBe(true)
    expect(q("[data-testid=canvas-panel]")!.textContent).toContain("Правит только владелец")
    expect((q("[data-testid=canvas-save]") as HTMLButtonElement).disabled).toBe(true)
    expect(onEdit).not.toHaveBeenCalled()
  })

  it("save is on for the owner with unsaved boards; undo, redo and the theme call their handlers", () => {
    const h = { onSave: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onTheme: vi.fn() }
    show(base({ ...h, dirty: new Set(["1:1"]), canUndo: true, canRedo: true }))
    click(q("[data-testid=canvas-save]")!)
    expect(h.onSave).toHaveBeenCalled()
    click(q("button[aria-label='Отменить']")!)
    click(q("button[aria-label='Вернуть']")!)
    click(q("[data-testid=canvas-theme]")!)
    expect(h.onUndo).toHaveBeenCalled(); expect(h.onRedo).toHaveBeenCalled(); expect(h.onTheme).toHaveBeenCalledWith("dark")
  })

  it("the dark theme draws the variable colours of the dark mode", () => {
    show(base({ theme: "dark" }))
    expect(q("[data-board-wrap='5:1'] [data-board]")!.style.background).toContain("rgb(17, 24, 39)")
    show(base({ theme: "light" }))
    expect(q("[data-board-wrap='5:1'] [data-board]")!.style.background).toContain("rgb(255, 255, 255)")
  })

  it("the pages of the document are a switch when there is more than one; a hidden node stays in the layers", () => {
    const page2 = { ...fx.doc, boards: fx.doc.boards.map((b) => (b.header.id === "1:1" ? { ...b, nodes: b.nodes.map((n) => (n.id === "1:2" ? { ...n, visible: false } : n)) } : b)) }
    show(base({ doc: page2 }))
    click(q("[data-testid=canvas-pages]")!)
    expect(Array.from(document.body.querySelectorAll("[role=option]")).map((e) => e.textContent)).toEqual(["Экраны", "Компоненты"])
    expect(q("[data-id='1:2']")!.style.display).toBe("none")
    click(Array.from(document.body.querySelectorAll("[role=option]"))[1]!)
    expect(all("[data-board-wrap]").map((e) => e.dataset.boardWrap)).toEqual(["5:10"])
  })
})
