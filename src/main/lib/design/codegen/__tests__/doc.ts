import type { Board, CanvasDocument, CanvasNode } from "../../../../../shared/design-canvas/model"
import { emptyDocument } from "../../../../../shared/design-canvas/model"

const text = (id: string, p: string, name: string, characters: string, extra: Partial<CanvasNode> = {}): CanvasNode =>
  ({ id, type: "TEXT", name, p, w: 100, h: 20, characters, style: { fontFamily: "Inter", fontSize: 14, fontWeight: 400 }, fills: [{ type: "SOLID", color: "#111827" }], ...extra }) as CanvasNode
const header = (id: string, name: string, extra: Partial<Board["header"]> = {}): Board["header"] => ({ id, name, page: "p", x: 0, y: 0, ...extra })

/** A document with a Button component set (2 variants), a 390 and a 1200 frame of one screen, a bound list, an action and a link. */
export function bindingDoc(): CanvasDocument {
  const doc = emptyDocument()
  const variant = (id: string, props: Record<string, string>, bg: string, label: string): CanvasNode[] => [
    { id, type: "COMPONENT", name: Object.entries(props).map(([k, v]) => `${k}=${v}`).join(", "), p: "c:0", x: 0, y: 0, w: 120, h: 40, layoutMode: "HORIZONTAL", primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", cornerRadius: 8, fills: [{ type: "SOLID", color: bg }], variantProperties: props },
    text(`${id}t`, id, "label", label, { w: 60 }),
  ]
  doc.boards.push({ header: header("c:0", "Button"), nodes: [{ id: "c:0", type: "COMPONENT_SET", name: "Button", w: 300, h: 100 }, ...variant("c:1", { kind: "primary" }, "$color/brand", "Go"), ...variant("c:2", { kind: "ghost" }, "#ffffff", "Back")] })
  doc.variables.collections.push({ id: "v", name: "T", modes: [{ modeId: "l", name: "Light" }, { modeId: "d", name: "Dark" }], defaultModeId: "l", variables: [{ id: "v1", name: "color/brand", type: "COLOR", values: { l: "#2563eb", d: "#60a5fa" } }] })
  const frame = (id: string, w: number, h: number, dev: string): Board => {
    const row = (n: number): CanvasNode[] => [
      { id: `${id}r${n}`, type: "FRAME", name: "row", p: `${id}l`, w: w - 32, h: 32, layoutMode: "HORIZONTAL", itemSpacing: 8, fills: [{ type: "SOLID", color: "#f3f4f6" }] } as CanvasNode,
      text(`${id}r${n}a`, `${id}r${n}`, "title", `Item ${n}`, { gora: { data: { read: "title" } } }),
    ]
    return {
      header: header(id, `Orders ${dev}`, { screen: "screen:web/orders.list", dev }),
      nodes: [
        { id, type: "FRAME", name: "root", w, h, layoutMode: "VERTICAL", paddingLeft: 16, paddingRight: 16, paddingTop: 16, itemSpacing: 12, fills: [{ type: "SOLID", color: "#ffffff" }], clipsContent: true } as CanvasNode,
        { id: `${id}l`, type: "FRAME", name: "list", p: id, w: w - 32, h: 120, layoutMode: "VERTICAL", itemSpacing: 4, gora: { bind: "endpoint:GET /api/orders", data: { list: "orders" } } } as CanvasNode,
        ...row(1), ...row(2), ...row(3),
        { id: `${id}i1`, type: "INSTANCE", name: "Button", p: id, w: 120, h: 40, componentId: "c:1", layoutMode: "HORIZONTAL", primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", cornerRadius: 8, fills: [{ type: "SOLID", color: "$color/brand" }], overrides: { "c:1t": { characters: "Order" } }, gora: { bind: "endpoint:POST /api/orders" } } as CanvasNode,
        { id: `${id}i2`, type: "INSTANCE", name: "Button", p: id, w: 120, h: 40, componentId: "c:2", layoutMode: "HORIZONTAL", primaryAxisAlignItems: "CENTER", counterAxisAlignItems: "CENTER", cornerRadius: 8, fills: [{ type: "SOLID", color: "#ffffff" }], gora: { go: "screen:web/cart" } } as CanvasNode,
      ],
    }
  }
  doc.boards.push(frame("m1", 390, 500, "m390"), frame("w1", 1200, 500, "web1200"))
  return doc
}
