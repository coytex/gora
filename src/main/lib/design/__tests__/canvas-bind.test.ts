import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { serializeDesignFile, type DesignScreen } from "../../../../shared/design"
import { loadFixtures } from "../../../../shared/design-canvas/__tests__/fixtures"
import { applyBindOp, applyLinkOp } from "../../../../shared/design-canvas/links"
import { checkCanvasLinks, syncCanvasScreens } from "../canvas-bind"
import { writeCanvasDocument } from "../canvas-store"
import { readDesignModel, writeDesignFile } from "../store"

let root = ""
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "gora-canvas-links-")) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const screen = (key: string, route: string): DesignScreen => ({ key, route, purpose: "x", regions: [], states: [], data: [], actions: [] }) as unknown as DesignScreen
async function setup() {
  const doc = loadFixtures().doc
  doc.boards.find((b) => b.header.id === "1:1")!.header.screen = "screen:web/login"
  doc.boards.find((b) => b.header.id === "2:1")!.header.screen = "screen:web/catalog"
  doc.index.pages[0]!.flowStartingPoints = [{ nodeId: "1:1", name: "Start" }]
  let d = doc
  const b = applyBindOp(d, { op: "set", node: "2:3", bind: { kind: "call", endpoint: "POST /api/cart", planned: true } })
  if (b.ok) d = b.doc
  const l = applyLinkOp(d, { op: "add", node: "2:5", spec: { on: "click", do: "go", to: "1:1" } })
  if (l.ok) d = l.doc
  await writeCanvasDocument(root, d)
  for (const [key, route] of [["screen:web/login", "/login"], ["screen:web/catalog", "/catalog"]] as const) {
    const ser = serializeDesignFile("screen", screen(key, route))
    if (!ser.ok) throw new Error("bad screen")
    await writeDesignFile(root, `screens/web/${key.split("/")[1]}.json`, ser.text)
  }
}

describe("canvas links on disk", () => {
  it("writes transitions and binds into the screen files and a journey for the flow, then writes nothing the second time", async () => {
    await setup()
    const r = await syncCanvasScreens(root)
    expect(r.screens.sort()).toEqual(["screen:web/catalog", "screen:web/login"])
    expect(r.journeys).toEqual(["journey:start"])
    const loaded = await readDesignModel(root)
    expect(loaded.gaps).toEqual([])
    const login = loaded.screens.find((s) => s.key === "screen:web/login")!
    expect(login.actions).toMatchObject([{ kind: "navigate", to: "screen:web/catalog", el: "1:2", trigger: "click", mode: "push" }])
    const catalog = loaded.screens.find((s) => s.key === "screen:web/catalog")!
    expect(catalog.actions.map((a) => [a.kind, (a as { to?: string }).to ?? a.calls, a.planned])).toEqual([["navigate", "screen:web/login", undefined], ["mutate", "endpoint:POST /api/cart", true]])
    expect(loaded.journeys[0]).toMatchObject({ key: "journey:start", successEnd: "screen:web/catalog" })
    const before = await readFile(join(root, ".gora/design/screens/web/login.json"), "utf8")
    const again = await syncCanvasScreens(root)
    expect(again).toEqual({ screens: [], journeys: [], skipped: [] })
    expect(await readFile(join(root, ".gora/design/screens/web/login.json"), "utf8")).toBe(before)
  })

  it("does not overwrite a journey that exists, and a canvas with no boards writes nothing", async () => {
    expect(await syncCanvasScreens(root)).toEqual({ screens: [], journeys: [], skipped: [] })
    await setup()
    await syncCanvasScreens(root)
    const path = join(root, ".gora/design/journeys/start.json")
    const text = (await readFile(path, "utf8")).replace("Сценарий из прототипа Figma", "Моё описание")
    await writeDesignFile(root, "journeys/start.json", text)
    await syncCanvasScreens(root)
    expect(await readFile(path, "utf8")).toContain("Моё описание")
  })

  it("checks bindings against the requests the server layer knows", async () => {
    await setup()
    const judged = await checkCanvasLinks(root, ["endpoint:GET /api/orders"])
    expect(judged.findings.map((f) => f.id)).toEqual(["links.board-unlinked"]) // F3 has no screen; the bound request is planned, so it is not unknown
    const none = await checkCanvasLinks(root, null)
    expect(none.findings.map((f) => f.id)).toEqual(["links.board-unlinked"])
    expect(Array.isArray(none.suggestions)).toBe(true)
  })
})
