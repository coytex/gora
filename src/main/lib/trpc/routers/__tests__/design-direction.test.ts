/**
 * The brand view's procedures, with the real file store on a temporary folder: the ONE brand and its history, approve and revoke, and who
 * may do which. There is no procedure to choose between brands: the agent writes the brand, the owner only approves or takes it back.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryKv } from "../../../structure/__tests__/memory-kv"
import { writeDesignFile } from "../../../design/store"
import { canon, completeBrandFixture, componentFixture, historyFixture, screenFixture } from "../../../design/__tests__/helpers"

const kv = memoryKv()
const project = { id: "p1", path: "" }
vi.mock("../../../db", () => ({
  getSqlite: () => kv,
  getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => project }) }) }) }),
  projects: { id: "id", path: "path" },
}))
vi.mock("drizzle-orm", async (orig) => ({ ...(await orig<typeof import("drizzle-orm")>()), eq: () => ({}) }))
vi.mock("../../../device-file-scope", () => ({ assertDevicePath: () => undefined }))
// every picture reference points at an asset that exists (the store itself is tested in design/__tests__/shots.test.ts)
vi.mock("../../../assets/service", async (orig) => ({ ...(await orig<typeof import("../../../assets/service")>()), getAssetStore: () => ({ resolveFile: () => ({}), createFromBufferSync: () => ({}), remove: () => true }) }))
import { AGENT_SCOPES, isProcedureAllowedForScopes } from "../../../../../shared/agent-scopes"
import { DEVICE_PROCEDURE_AREAS } from "../../../../../shared/device-role-map"
import { designRouter } from "../design"
import { designKeys, loadApprovals } from "../../../design/profile-store"
import { setJson } from "../../../db/kv"

const owner = () => designRouter.createCaller({ identity: { kind: "local-renderer", windowId: 1 }, getWindow: () => null } as never)
const agent = () => designRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes: ["runs:start"] }, getWindow: () => null } as never)

const root = mkdtempSync(join(tmpdir(), "design-brand-"))
project.path = root
afterAll(() => rmSync(root, { recursive: true, force: true }))

async function seed(history: Array<[string, number]> = []) {
  rmSync(join(root, ".gora"), { recursive: true, force: true })
  kv.data.clear()
  kv.data.set("structure.mode.v1:p1", JSON.stringify({ enabled: true }))
  await writeDesignFile(root, "brand.json", canon("brand", completeBrandFixture()))
  await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
  await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture()))
  for (const [slug, at] of history) await writeDesignFile(root, `brand.options/${slug}.json`, canon("brandOption", historyFixture(slug, at)))
}
beforeEach(() => seed())

describe("design.brand", () => {
  it("gives the one brand with its rationale, an empty history and the component names", async () => {
    const view = await owner().brand({ projectId: "p1" })
    expect(view.brand?.key).toBe("brand")
    expect(view.brand?.rationale?.basedOn).toBe("new")
    expect(view.history).toEqual([])
    expect(view).not.toHaveProperty("options")
    expect(view.components).toEqual([{ key: "component:button", name: "button", purpose: "Primary action", states: ["default", "focus", "disabled"] }])
  })

  it("lists the history newest first and reads a file of the earlier format as the oldest entry", async () => {
    await seed([["20261101-090000", 1_000], ["20261201-100000", 3_000], ["20261115-120000", 2_000]])
    // the earlier format: a title and a one-line rationale, no date
    writeFileSync(join(root, ".gora/design/brand.options/old.json"), canon("brandOption", { ...historyFixture("old"), archivedAt: undefined, title: "Old", rationale: "one line" }))
    const view = await owner().brand({ projectId: "p1" })
    expect(view.history.map((h) => h.key)).toEqual(["brand-option:20261201-100000", "brand-option:20261115-120000", "brand-option:20261101-090000", "brand-option:old"])
    expect(view.history.at(-1)).toMatchObject({ title: "Old", rationale: "one line" })
  })

  it("is empty for a project with no design folder", async () => {
    rmSync(join(root, ".gora"), { recursive: true, force: true })
    expect(await owner().brand({ projectId: "p1" })).toEqual({ brand: null, history: [], components: [] })
  })

  it("shows a bare brand of the earlier format without a rationale: it reads, it does not break", async () => {
    await writeDesignFile(root, "brand.json", canon("brand", { key: "brand", essence: "e", tone: "t", prohibitions: [], tokens: [], typeScale: [], radii: [], rules: [] }))
    const view = await owner().brand({ projectId: "p1" })
    expect(view.brand?.rationale).toBeUndefined()
    const snap = await owner().get({ projectId: "p1" })
    expect(snap.stages.brand.status).toBe("proposed")
    expect(snap.overview.findings.some((f) => f.rule === "brand.rationale")).toBe(true)
  })
})

describe("the owner's brand actions", () => {
  it("has no procedure to choose a direction: the brand is the one the agent wrote", () => {
    // the design plugin's own procedures (design-provider.ts) put a generated screen on the canvas; they choose no brand direction
    expect(Object.keys(designRouter._def.procedures).filter((p) => !/^(gen|provider)[A-Z]/.test(p) && /direction|choose|pick/i.test(p))).toEqual([])
    expect(DEVICE_PROCEDURE_AREAS["design.chooseDirection"]).toBeUndefined()
  })

  it("approves the brand, and a history entry changes nothing about the approval; revoking takes it back", async () => {
    await owner().approve({ projectId: "p1", stage: "brand" })
    expect((await owner().get({ projectId: "p1" })).stages.brand.status).toBe("approved")
    await writeDesignFile(root, "brand.options/20261201-100000.json", canon("brandOption", historyFixture()))
    const snap = await owner().get({ projectId: "p1" })
    expect(snap.stages.brand.status).toBe("approved")
    expect(snap.counts.brandOptions).toBe(1)
    await owner().unapprove({ projectId: "p1", stage: "brand" })
    expect((await owner().get({ projectId: "p1" })).stages.brand.status).toBe("proposed")
    expect(loadApprovals("p1", kv).brand).toBeUndefined()
  })
})

describe("who may do what", () => {
  it("keeps approve and unapprove with the owner's devices; reading the brand is a plain read, outside every agent token scope", () => {
    for (const name of ["approve", "unapprove"]) expect(DEVICE_PROCEDURE_AREAS[`design.${name}`]).toMatchObject({ area: "projects", access: "write", ownerOnly: true })
    for (const name of ["brand", "screens", "screen"]) expect(DEVICE_PROCEDURE_AREAS[`design.${name}`]).toEqual({ area: "projects", access: "read" })
    for (const name of ["brand", "approve", "unapprove", "screens", "screen"]) expect(isProcedureAllowedForScopes(`design.${name}`, Object.keys(AGENT_SCOPES))).toBe(false)
  })

  it("refuses an agent identity in the router itself and approves nothing", async () => {
    await expect(agent().approve({ projectId: "p1", stage: "brand" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(agent().unapprove({ projectId: "p1", stage: "brand" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(loadApprovals("p1", kv)).toEqual({})
  })
})

describe("design.screens and design.screen", () => {
  it("gives the map a compact view: blocks, numbered transitions, journeys, component names", async () => {
    await writeDesignFile(root, "screens/web/orders.new.json", canon("screen", screenFixture("orders.new")))
    await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture("orders.list", {
      actions: [{ id: "sort", kind: "local", localReason: "rows already loaded" }, { id: "create", label: "Create", kind: "navigate", to: "screen:web/orders.new" }],
    })))
    await writeDesignFile(root, "journeys/create.json", canon("journey", { key: "journey:create", purpose: "Create an order", steps: [{ ref: "screen:web/orders.list@create" }, { ref: "screen:web/orders.new" }], successEnd: "screen:web/orders.new" }))
    const view = await owner().screens({ projectId: "p1" })
    const list = view.screens.find((s) => s.key === "screen:web/orders.list")!
    expect(list.transitions).toEqual([{ n: 2, id: "create", label: "Create", to: "screen:web/orders.new" }])
    expect(list.regions).toEqual([{ id: "list", uses: ["component:button"] }])
    expect(view.journeys).toEqual([{ key: "journey:create", name: "create", steps: ["screen:web/orders.list@create", "screen:web/orders.new"], successEnd: "screen:web/orders.new" }])
    expect(view.components).toEqual([{ key: "component:button", name: "button" }])
    // nothing of the files' text beyond that goes out
    expect(JSON.stringify(view)).not.toContain("See today's orders")
  })

  it("puts the address of a screen's picture into its thumbnail, and nothing on a screen without one", async () => {
    await writeDesignFile(root, "screens/web/orders.new.json", canon("screen", screenFixture("orders.new")))
    await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture("orders.list")))
    setJson(designKeys.shots("p1"), {
      shots: [{ id: "shot-aaaaaa1", screen: "screen:web/orders.list", state: "ready", viewport: "desktop", theme: "light", assetId: "abcd1234efgh", sha256: "a".repeat(64), bytes: 1000, mime: "image/png", at: 1000, by: "chat-1" }],
    }, kv)
    const view = await owner().screens({ projectId: "p1" })
    expect(view.screens.find((s) => s.key === "screen:web/orders.list")!.thumbnail).toBe("gora-asset://abcd1234efgh")
    expect(view.screens.find((s) => s.key === "screen:web/orders.new")!.thumbnail).toBeUndefined()
    setJson(designKeys.shots("p1"), { shots: [] }, kv)
  })

  it("gives one screen in full with its journeys and components, and says when it is not there", async () => {
    await writeDesignFile(root, "journeys/c.json", canon("journey", { key: "journey:c", purpose: "p", steps: [{ ref: "screen:web/orders.list" }], successEnd: "screen:web/orders.list" }))
    const one = await owner().screen({ projectId: "p1", key: "screen:web/orders.list" })
    expect(one.screen.purpose).toBe("See today's orders")
    expect(one.screen.actions).toHaveLength(2)
    expect(one.journeys).toEqual([{ key: "journey:c", name: "c" }])
    expect(one.components).toEqual([{ key: "component:button", name: "button", states: ["default", "focus", "disabled"] }])
    await expect(owner().screen({ projectId: "p1", key: "screen:web/none" })).rejects.toMatchObject({ code: "NOT_FOUND" })
  })
})
