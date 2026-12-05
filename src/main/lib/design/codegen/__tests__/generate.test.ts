import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { fixtureMedia, loadFixtures } from "../../../../../shared/design-canvas/__tests__/fixtures"
import { classesOf } from "../css-tw"
import { generate, screensOf } from "../generate"
import { outlineOf } from "../outline"
import { buildTokens } from "../tokens"
import { writeGenerated } from "../write"
import { bindingDoc } from "./doc"

const text = (r: ReturnType<typeof generate>, suffix: string): string => String(r.files.find((f) => f.path.endsWith(suffix))?.content)

describe("css to tailwind", () => {
  it("uses utilities where they exist and arbitrary properties elsewhere", () => {
    expect(classesOf({ display: "flex", "flex-direction": "column", gap: "12px 12px", padding: "20px 16px 20px 16px", width: "fit-content", flex: "1 1 0px" })).toBe("flex flex-col gap-[12px] px-[16px] py-[20px] w-fit flex-1")
    expect(classesOf({ "box-shadow": "0 6px 12px rgba(0,0,0,.35)", "border-radius": "8px 8px 8px 8px" })).toBe("[box-shadow:0_6px_12px_rgba(0,0,0,.35)] rounded-[8px]")
    expect(classesOf({ background: "linear-gradient(#ffffff,#ffffff)" }, { bg: "surface" })).toBe("bg-surface")
  })
})

describe("tokens", () => {
  it("writes @theme and a dark override", () => {
    const t = buildTokens(bindingDoc())
    expect(t.css).toContain("@theme {\n  --color-brand: #2563eb;")
    expect(t.css).toContain('[data-theme="dark"] {\n  --color-brand: #60a5fa;')
  })
})

describe("generate from the fixtures", () => {
  const make = () => {
    const doc = loadFixtures().doc
    doc.boards.filter((b) => /^[1-5]:1$/.test(b.header.id)).forEach((b, i) => { b.header.screen = `screen:web/f${i + 1}` })
    return doc
  }
  const media = (s: string) => { const u = fixtureMedia(s); return u ? { bytes: Buffer.from(u.split(",")[1]!, "base64"), ext: "png" } : null }
  it("is deterministic and writes one view, container, fixtures per screen", () => {
    const a = generate(make(), { media }), b = generate(make(), { media })
    expect(a.files.map((f) => [f.path, String(f.content)])).toEqual(b.files.map((f) => [f.path, String(f.content)]))
    for (let i = 1; i <= 5; i++) for (const n of ["Screen.view.tsx", "Screen.tsx", "Screen.fixtures.ts"]) expect(a.files.some((f) => f.path === `src/screens/web/f${i}/${n}`)).toBe(true)
    expect(a.manifest.files.length).toBe(a.files.length - 1)
    expect(text(a, "f2/Screen.view.tsx")).toContain("max-w-[390px]")
  })
  it("inlines an instance that overrides more than text and says so", () => {
    expect(generate(make(), { media }).warnings.join("\n")).toContain("written inline")
  })
  it("writes the media a fill uses", () => {
    expect(generate(make(), { media }).files.some((f) => f.path === "public/media/fixture-wide.png")).toBe(true)
  })
})

describe("components, bindings, frames", () => {
  const r = generate(bindingDoc())
  it("makes a typed component with variant and text props", () => {
    const c = text(r, "components/Button.tsx")
    expect(c).toContain('kind?: "primary" | "ghost"')
    expect(c).toContain("label?: string")
    expect(c).toContain('case "ghost":')
  })
  it("turns instances into calls with props, an action and a link", () => {
    const v = text(r, "orders-list/Screen.view.tsx")
    expect(v).toContain('<Button kind="primary" label="Order"')
    expect(v).toContain("actions?.createOrder?.()")
    expect(v).toContain('go?.("/cart")')
    expect(v).toContain('import { Button } from "@/components/Button"')
  })
  it("renders a bound list from its row template with the frame's rows as samples", () => {
    const v = text(r, "orders-list/Screen.view.tsx")
    expect(v).toContain("(data?.orders ?? []).map((row, i) => (")
    expect(v).toContain("{row.title}")
    expect(text(r, "orders-list/Screen.fixtures.ts")).toContain('{"title":"Item 2"}')
    const api = text(r, "src/api/orders.ts")
    expect(api).toContain("export function useOrders()")
    expect(api).toContain("export function useCreateOrder()")
    expect(text(r, "orders-list/Screen.tsx")).toContain("useOrders()")
  })
  it("makes one view per frame and switches them by breakpoint", () => {
    const v = text(r, "orders-list/Screen.view.tsx")
    expect(v).toContain("OrdersListMobileView")
    expect(v).toContain("OrdersListWebView")
    expect(v).toContain("min-[901px]:hidden")
    expect(screensOf(bindingDoc()).map((s) => s.boards.length)).toEqual([2])
  })
  it("marks planned endpoints", () => {
    expect(text(generate(bindingDoc(), { plannedEndpoints: ["GET /api/orders"] }), "src/api/orders.ts")).toContain("TODO(server)")
  })
  it("adds node ids only on request", () => {
    expect(text(r, "orders-list/Screen.view.tsx")).not.toContain("data-gora-node")
    expect(text(generate(bindingDoc(), { nodeIds: true }), "orders-list/Screen.view.tsx")).toContain('data-gora-node="m1"')
  })
  it("outlines a board", () => {
    const doc = bindingDoc()
    expect(outlineOf(doc.boards.find((b) => b.header.id === "m1")!, doc)).toContain('m1l FRAME "list"')
  })
})

describe("writing", () => {
  it("rewrites generated files, keeps agent files, reports hand edits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-write-"))
    const r = generate(bindingDoc())
    const first = await writeGenerated(dir, r)
    expect(first.written.length).toBe(r.files.length)
    writeFileSync(join(dir, "src/screens/web/orders-list/Screen.tsx"), "// mine\n")
    writeFileSync(join(dir, "src/components/Button.tsx"), "// hand edited\n")
    const second = await writeGenerated(dir, r)
    expect(second.kept).toContain("src/screens/web/orders-list/Screen.tsx")
    expect(second.conflicts).toEqual(["src/components/Button.tsx"])
    expect(readFileSync(join(dir, "src/screens/web/orders-list/Screen.tsx"), "utf8")).toBe("// mine\n")
    const forced = await writeGenerated(dir, r, { force: true })
    expect(forced.conflicts).toEqual([])
  })
  it("refuses a path outside the project", async () => {
    await expect(writeGenerated(mkdtempSync(join(tmpdir(), "cg-w2-")), { files: [{ path: "../x", content: "", kind: "support", owner: "generated" }], screens: [], manifest: {} as never, warnings: [] })).rejects.toThrow()
  })
})

describe("hostile values", () => {
  it("escapes instance text for JSX and rejects a non-identifier data id", () => {
    const doc = bindingDoc()
    const evil = 'Say "hi" \\" onClick={x} z="'
    for (const b of doc.boards) for (const n of b.nodes) {
      if (n.id.endsWith("i1") && n.overrides) (n.overrides as Record<string, { characters: string }>)["c:1t"]!.characters = evil
      if (n.id.endsWith("r1a") && n.gora?.data) (n.gora.data as Record<string, unknown>).id = "x}; fetch(1); const y={y"
    }
    const r = generate(doc)
    const all = r.files.filter((f) => typeof f.content === "string").map((f) => f.content as string).join("\n")
    expect(all).toContain("label={")
    expect(all).not.toContain("fetch(1)")
  })
})
describe("first write does not take over project files", () => {
  it("reports an existing file generation never wrote as a conflict", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-w3-"))
    mkdirSync(join(dir, "src/components"), { recursive: true })
    writeFileSync(join(dir, "src/components/Button.tsx"), "// the project own\n")
    const rep = await writeGenerated(dir, generate(bindingDoc()))
    expect(rep.conflicts).toEqual(["src/components/Button.tsx"])
    expect(readFileSync(join(dir, "src/components/Button.tsx"), "utf8")).toBe("// the project own\n")
  })
})
