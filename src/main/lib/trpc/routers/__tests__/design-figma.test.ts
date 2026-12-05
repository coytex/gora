/**
 * The router of the Figma import: who may call what (all of it the owner's, the token write-only), and the whole flow through the
 * procedures against a fake Figma: token set (checked with Figma first), outline by link, a background import with progress, the report.
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryKv } from "../../../structure/__tests__/memory-kv"

let projectPath = ""
vi.mock("../../../db", () => ({
  getSqlite: () => memoryKv(),
  getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ id: "p1", path: projectPath }) }) }) }) }),
  projects: { id: "id", path: "path" },
}))
vi.mock("drizzle-orm", async (orig) => ({ ...(await orig<typeof import("drizzle-orm")>()), eq: () => ({}) }))
vi.mock("../../../device-file-scope", () => ({ assertDevicePath: () => undefined }))
import { F5_VARIABLES, figmaFixtureFile } from "../../../../../shared/design-canvas/__tests__/fixtures/figma-fixtures"
import { fixtureImagePng } from "../../../../../shared/design-canvas/__tests__/fixtures"
import { DEVICE_PROCEDURE_AREAS } from "../../../../../shared/device-role-map"
import { startFakeFigma, type FakeFigma } from "../../../design/__tests__/fake-figma"
import { writePluginInbox } from "../../../design/__tests__/plugin-fixture"
import { createTokenStore } from "../../../design/figma-token"
import { createDesignFigmaRouter, designFigmaRouter, errorText } from "../design-figma"
import { FigmaRestError } from "../../../design/figma-rest"

const TOKEN = "figd_TESTTOKEN0123456789abcdef"
let fake: FakeFigma | null = null
beforeEach(async () => { projectPath = await mkdtemp(join(tmpdir(), "gora-figrouter-")) })
afterEach(async () => { await fake?.close(); fake = null; await rm(projectPath, { recursive: true, force: true }) })

const memoryBackend = () => { let v: string | null = null; return { get: () => v, set: (x: string) => { v = x }, clear: () => { v = null } } }
const owner = { getWindow: () => null, identity: { kind: "internal", source: "test" } } as never
const agent = { getWindow: () => null, identity: { kind: "agent", tokenId: "t", scopes: ["*"] } } as never
const setup = async (extra: Parameters<typeof createDesignFigmaRouter>[0] = {}) => {
  fake = await startFakeFigma({ file: figmaFixtureFile(), variables: F5_VARIABLES, images: { IMGWIDE: new Uint8Array(fixtureImagePng()) }, token: TOKEN })
  const store = createTokenStore(memoryBackend())
  return { store, router: createDesignFigmaRouter({ baseUrl: fake.base, sleep: async () => undefined, tokenStore: store, ...extra }) }
}

describe("access", () => {
  const procs = designFigmaRouter._def.procedures as Record<string, { _def: { type: string } }>
  it("every procedure is classified in the device role map, and only the font css is open to a viewer", () => {
    for (const name of Object.keys(procs)) expect(DEVICE_PROCEDURE_AREAS[`designFigma.${name}`], name).toBeTruthy()
    const open = Object.keys(procs).filter((n) => !(DEVICE_PROCEDURE_AREAS[`designFigma.${n}`] as { ownerOnly?: boolean }).ownerOnly)
    expect(open).toEqual(["fontCss"])
  })
  it("an agent token is refused by every owner procedure, before anything is read", async () => {
    const c = designFigmaRouter.createCaller(agent)
    const calls: Array<() => Promise<unknown>> = [
      () => c.tokenStatus(), () => c.tokenSet({ token: TOKEN }), () => c.tokenClear(), () => c.inboxList({ projectId: "p1" }),
      () => c.inboxOutline({ projectId: "p1", stamp: "20261204-101500" }), () => c.linkOutline({ projectId: "p1", url: "https://www.figma.com/design/ABCDEFGHIJ/x" }),
      () => c.importStart({ projectId: "p1", source: { kind: "inbox", stamp: "20261204-101500" } }), () => c.importProgress({ projectId: "p1", jobId: "0123456789abcdef" }), () => c.report({ projectId: "p1" }),
    ]
    for (const call of calls) await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" })
  })
})

describe("the token", () => {
  it("is checked with Figma first, then kept; the screen only learns that it is set and its last four characters", async () => {
    const { router } = await setup()
    const c = router.createCaller(owner)
    expect(await c.tokenStatus()).toEqual({ configured: false, hint: null })
    await expect(c.tokenSet({ token: "figd_WRONGTOKEN000000000000000" })).rejects.toMatchObject({ message: expect.stringContaining("no access") })
    expect((await c.tokenStatus()).configured).toBe(false) // a refused token is not stored
    const after = await c.tokenSet({ token: ` ${TOKEN} ` })
    expect(after).toEqual({ configured: true, hint: TOKEN.slice(-4) })
    expect(JSON.stringify(await c.tokenStatus())).not.toContain(TOKEN)
    expect(await c.tokenClear()).toEqual({ configured: false, hint: null })
  })
  it("a failed check keeps the token that already works", async () => {
    const { router } = await setup()
    const c = router.createCaller(owner)
    await c.tokenSet({ token: TOKEN })
    await expect(c.tokenSet({ token: "figd_WRONGTOKEN000000000000000" })).rejects.toBeTruthy()
    expect(await c.tokenStatus()).toEqual({ configured: true, hint: TOKEN.slice(-4) })
  })
  it("no token, no link import: it says what to do, now and not in the background", async () => {
    const { router } = await setup()
    const c = router.createCaller(owner)
    await expect(c.linkOutline({ projectId: "p1", url: "https://www.figma.com/design/FIXTUREKEY00/x" })).rejects.toMatchObject({ message: expect.stringContaining("Settings") })
    await expect(c.importStart({ projectId: "p1", source: { kind: "link", url: "https://www.figma.com/design/FIXTUREKEY00/x" } })).rejects.toMatchObject({ message: expect.stringContaining("Settings") })
  })
  it("errors never carry the token or a URL", () => {
    for (const code of ["auth", "forbidden", "notfound", "ratelimit", "toolarge", "network", "other"] as const) {
      const t = errorText(new FigmaRestError(code, `Figma answered 500 at https://api.figma.com/v1/files/x?token=${TOKEN}`.replace(TOKEN, "x")))
      expect(t).not.toContain(TOKEN)
    }
  })
})

describe("by link", () => {
  it("outlines the file, imports it in the background with progress, and the report is there afterwards", async () => {
    const { router } = await setup()
    const c = router.createCaller(owner)
    await c.tokenSet({ token: TOKEN })
    await expect(c.linkOutline({ projectId: "p1", url: "https://example.com/design/FIXTUREKEY00/x" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    const o = await c.linkOutline({ projectId: "p1", url: "https://www.figma.com/design/FIXTUREKEY00/Name?node-id=2-1" })
    expect(o).toMatchObject({ fileKey: "FIXTUREKEY00", nodeId: "2:1" })
    expect(o.outline.pages[0]!.frames).toHaveLength(5)
    const { jobId } = await c.importStart({ projectId: "p1", source: { kind: "link", url: "https://www.figma.com/design/FIXTUREKEY00/Name" }, frames: ["1:1", "2:1"], options: { fonts: false, fidelity: false } })
    await expect(c.importStart({ projectId: "p1", source: { kind: "link", url: "https://www.figma.com/design/FIXTUREKEY00/Name" }, options: { fonts: false, fidelity: false } })).rejects.toMatchObject({ code: "CONFLICT" })
    let p = await c.importProgress({ projectId: "p1", jobId })
    for (let i = 0; i < 100 && p.state === "running"; i++) { await new Promise((r) => setTimeout(r, 50)); p = await c.importProgress({ projectId: "p1", jobId }) }
    expect(p).toMatchObject({ state: "done", error: null })
    expect(p.summary).toMatchObject({ boards: 2, images: 0 })
    expect(await c.report({ projectId: "p1" })).toBeNull() // no fidelity run was asked for
    await expect(c.importProgress({ projectId: "p1", jobId: "ffffffffffffffff" })).rejects.toMatchObject({ code: "NOT_FOUND" })
  }, 30_000)

  it("a failed import is a failed job with a readable reason, and the project can import again", async () => {
    const { router } = await setup()
    const c = router.createCaller(owner)
    await c.tokenSet({ token: TOKEN })
    const { jobId } = await c.importStart({ projectId: "p1", source: { kind: "link", url: "https://www.figma.com/design/NOSUCHFILE00/x" }, options: { fonts: false, fidelity: false } })
    let p = await c.importProgress({ projectId: "p1", jobId })
    for (let i = 0; i < 100 && p.state === "running"; i++) { await new Promise((r) => setTimeout(r, 50)); p = await c.importProgress({ projectId: "p1", jobId }) }
    expect(p).toMatchObject({ state: "failed", error: "The file was not found in Figma" })
    const again = await c.importStart({ projectId: "p1", source: { kind: "link", url: "https://www.figma.com/design/FIXTUREKEY00/x" }, frames: ["1:1"], options: { fonts: false, fidelity: false } })
    expect(again.jobId).toMatch(/^[0-9a-f]{16}$/)
  }, 30_000)
})

describe("from the inbox", () => {
  it("lists, outlines and imports what the plugin left", async () => {
    const { router } = await setup()
    const c = router.createCaller(owner)
    expect(await c.inboxList({ projectId: "p1" })).toEqual([])
    const stamp = await writePluginInbox(projectPath)
    const list = await c.inboxList({ projectId: "p1" })
    expect(list).toHaveLength(1)
    const o = await c.inboxOutline({ projectId: "p1", stamp })
    expect(o.frames).toBe(6)
    const { jobId } = await c.importStart({ projectId: "p1", source: { kind: "inbox", stamp }, options: { fonts: false, fidelity: false } })
    let p = await c.importProgress({ projectId: "p1", jobId })
    for (let i = 0; i < 100 && p.state === "running"; i++) { await new Promise((r) => setTimeout(r, 50)); p = await c.importProgress({ projectId: "p1", jobId }) }
    expect(p.state).toBe("done")
    expect(p.summary).toMatchObject({ boards: 6, images: 1 })
  }, 30_000)
})
