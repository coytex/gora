// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { tableKey, type StructureItemView } from "../../../shared/structure"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { UnitView } from "../../../shared/structure"
import { item, sampleTables, sampleUnits, unitItems } from "./structure-fixtures"


import { StructureData } from "./structure-data"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", RO)
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; constructor(_t?: string) {} })
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 800 })
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 600 })
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  document.body.innerHTML = ""
})
async function mount(items = sampleTables(), units?: UnitView[], extra: { search?: string; selectedKey?: string | null } = {}) {
  root = createRoot(document.body.appendChild(document.createElement("div")))
  await act(async () => root!.render(<StructureData items={items} selectedKey={extra.selectedKey ?? null} onSelect={() => undefined} search={extra.search ?? ""} units={units} resources={[{ key: "p2p", label: "P2P-обмен" }]} />))
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}
const all = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))

/** A big schema: an AI part (p2p), tables that only share a prefix (lp_, user_) and loose ones; some refer to others. */
function bigSchema(): StructureItemView[] {
  const table = (name: string, over: Partial<StructureItemView> = {}) => item(tableKey(name), { kind: "table", name, status: "live", planned: false, inCode: true, ...over })
  const ref = (to: string) => ({ columns: [{ name: "id", type: "int", primaryKey: true }, { name: `${to}_id`, type: "int", ref: `${to}.id` }] })
  return [
    ...Array.from({ length: 10 }, (_, i) => table(`p2p_t${i}`, { resource: "p2p", groupAi: true, details: i < 3 ? ref("user_accounts") : i === 3 ? ref("p2p_t0") : {} })),
    ...Array.from({ length: 8 }, (_, i) => table(`lp_t${i}`, { details: i === 0 ? ref("user_accounts") : {} })),
    table("user_accounts"),
    table("user_sessions", { details: ref("user_accounts") }),
    ...Array.from({ length: 6 }, (_, i) => table(`misc${i}`)),
    table("solo_one"),
  ]
}

describe("StructureData", () => {
  it("marks only deviations: a table that simply works carries no dot, and a table says how many fields it has", async () => {
    await mount()
    const tables = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="structure-data-table"]'))
    expect(tables.length).toBeGreaterThan(0)
    for (const table of tables) {
      const marked = table.querySelector('[data-testid="structure-data-dot"]') !== null
      expect(marked).toBe(table.dataset.status !== "ok" && !table.className.includes("bg-transparent"))
    }
    expect(document.querySelector('[data-testid="structure-data"]')!.textContent).not.toMatch(/колонок:/)
  })

  it("a one-backend project shows its tables with no service frames", async () => {
    await mount()
    expect(all("structure-data-table").length).toBeGreaterThanOrEqual(3)
    expect(all("structure-data-unit")).toHaveLength(0)
  })

  it("several own services: the tables of a service sit in its frame, named after it", async () => {
    await mount(unitItems(), sampleUnits())
    // reports has no tables: no frame for it
    expect(all("structure-data-unit").map((u) => u.dataset.unit)).toEqual(["api", "billing", "worker"])
    expect(all("structure-data-unit")[0]!.textContent).toBe("api2")
    expect(all("structure-data-table").map((t) => t.dataset.key).sort()).toEqual(["table:api:orders", "table:api:users", "table:billing:invoices", "table:worker:jobs"])
  })

  it("a small schema keeps its look: no frames, every table drawn", async () => {
    await mount()
    expect(document.querySelector<HTMLElement>('[data-testid="structure-data"]')!.dataset.large).toBe("false")
    expect(all("structure-data-group")).toHaveLength(0)
    expect(all("structure-data-group-open")).toHaveLength(0)
  })

  it("a big schema opens as folded frames by part: the name and «N таблиц», no table drawn; the few lines between frames carry no text, the frame under the pointer shows its references and the other frame says how many", async () => {
    await mount(bigSchema())
    expect(document.querySelector<HTMLElement>('[data-testid="structure-data"]')!.dataset.large).toBe("true")
    expect(all("structure-data-table")).toHaveLength(0)
    expect(all("structure-data-group").map((g) => g.textContent)).toEqual(["P2P-обмен10 таблиц", "lp8 таблиц", "user2 таблицы", "Остальные таблицы7 таблиц"])
    // one filled tile each: no node type the canvas library draws a box of its own for
    expect(document.querySelector(".react-flow__node-group, .react-flow__node-default, .react-flow__node-input, .react-flow__node-output")).toBeNull()
    // a grid with the lines routed between the tiles: nothing is written on a line
    expect(all("structure-graph-edge").length).toBeGreaterThan(0)
    expect(document.querySelector('[data-testid="structure-graph-edges"]')!.textContent).toBe("")
    expect(all("structure-data-link-said")).toHaveLength(0)
    const tile = document.querySelector<HTMLElement>('[data-testid="structure-data-group"][data-group="part:p2p"]')!
    await act(async () => { tile.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })) })
    const said = all("structure-data-link-said").map((x) => x.textContent)
    expect(said.length).toBeGreaterThan(0)
    expect(said.every((x) => /связ/.test(x ?? ""))).toBe(true)
    // only the lines of that frame are drawn
    expect(all("structure-graph-edge").every((e) => e.dataset.edge!.includes("part:p2p"))).toBe(true)
  })

  it("a click opens a frame in place: its tables inside a named panel; a second click folds it", async () => {
    await mount(bigSchema())
    await act(async () => void document.querySelector<HTMLElement>('[data-testid="structure-data-group"][data-group="part:p2p"]')!.click())
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    const open = document.querySelector<HTMLElement>('[data-testid="structure-data-group-open"][data-group="part:p2p"]')!
    expect(open.textContent).toBe("P2P-обмен10 таблиц")
    expect(all("structure-data-table")).toHaveLength(10)
    expect(all("structure-data-group")).toHaveLength(3)
    await act(async () => void open.querySelector("button")!.click())
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(all("structure-data-table")).toHaveLength(0)
  })

  it("a search opens the frames that hold a match and dims the others", async () => {
    await mount(bigSchema(), undefined, { search: "user_sess" })
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(all("structure-data-group-open").map((g) => g.dataset.group)).toEqual(["prefix:user"])
    expect(all("structure-data-group").every((g) => g.className.includes("opacity-[0.55]"))).toBe(true)
  })
})
