/** design.buildMissing / acceptScreen / unacceptScreen / noteScreen / screenShots / screenNotes / impact: owner-only on every path in, and the flows behind them. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryKv } from "../../../structure/__tests__/memory-kv"
import { writeDesignFile } from "../../../design/store"
import { brandFixture, canon, componentFixture, screenFixture } from "../../../design/__tests__/helpers"

const state = vi.hoisted(() => ({ tasks: new Map<string, { id: string; taskChatId: string; title: string; status: string }>(), created: [] as any[], store: null as any }))
const kv = memoryKv()
const project = { id: "p1", path: "" }
vi.mock("../../../db", () => ({
  getSqlite: () => kv,
  getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => project }) }) }) }),
  projects: { id: "id", path: "path" },
}))
vi.mock("drizzle-orm", async (orig) => ({ ...(await orig<typeof import("drizzle-orm")>()), eq: () => ({}) }))
vi.mock("../../../device-file-scope", () => ({ assertDevicePath: () => undefined }))
vi.mock("../../../assets/service", async (orig) => ({ ...(await orig<typeof import("../../../assets/service")>()), getAssetStore: () => state.store }))
vi.mock("../../../project-orchestrator/repository", () => ({
  findActiveProjectChat: () => ({ id: "main-chat" }),
  ensureProjectChat: () => ({ chat: { id: "main-chat" } }),
  getTaskByIdempotencyKey: (_chat: string, key: string) => state.tasks.get(key) ?? null,
  createProjectTask: async (input: any) => {
    const have = state.tasks.get(input.idempotencyKey)
    if (have) return { task: have, created: false }
    const task = { id: `t${state.tasks.size + 1}`, taskChatId: `c${state.tasks.size + 1}`, title: input.title, status: "queued" }
    state.tasks.set(input.idempotencyKey, task)
    state.created.push(input)
    return { task, created: true }
  },
}))
vi.mock("../../../project-orchestrator/runner", () => ({ projectTaskRunner: { enqueue: vi.fn() } }))
vi.mock("../../../structure/plan-build-default", () => ({
  engineFor: async () => ({ provider: "claude-code", model: null }),
  defaultBuildDeps: () => ({ createTask: async () => ({ taskId: "server-task", created: true }), start: () => undefined }),
}))
import { AGENT_SCOPES, isProcedureAllowedForScopes } from "../../../../../shared/agent-scopes"
import { DEVICE_PROCEDURE_AREAS } from "../../../../../shared/device-role-map"
import { emptyDesignScan } from "../../../../../shared/design-scan"
import { AssetStore, createMemoryAssetRepository } from "../../../assets/service"
import { approveStage } from "../../../design/approval"
import { readDesignModel } from "../../../design/store"
import { saveScan } from "../../../design/profile-store"
import { designRouter } from "../design"
import { designPipelineRouter } from "../design-pipeline"

const OWNER_WRITES = ["buildMissing", "acceptScreen", "unacceptScreen", "noteScreen"] as const
const READS = ["screenShots", "screenNotes", "impact"] as const
const S = "screen:web/orders.list"
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png")])

const owner = () => designRouter.createCaller({ identity: { kind: "local-renderer", windowId: 1 }, getWindow: () => null } as never)
const agent = () => designRouter.createCaller({ identity: { kind: "agent", tokenId: "t", scopes: [] }, getWindow: () => null } as never)

const root = mkdtempSync(join(tmpdir(), "design-pipeline-router-"))
project.path = root
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("the pipeline procedures in the role map", () => {
  const all = [...OWNER_WRITES, ...READS]

  it("every procedure of the router has its entry; the owner's writes are owner-only, the reads are plain project reads", () => {
    expect(Object.keys(designPipelineRouter._def.procedures).sort()).toEqual([...all].sort())
    for (const name of OWNER_WRITES) expect(DEVICE_PROCEDURE_AREAS[`design.${name}`]).toEqual({ area: "projects", access: "write", ownerOnly: true })
    for (const name of READS) expect(DEVICE_PROCEDURE_AREAS[`design.${name}`]).toEqual({ area: "projects", access: "read" })
  })

  it("is outside every agent token scope", () => {
    expect(all.filter((n) => isProcedureAllowedForScopes(`design.${n}`, Object.keys(AGENT_SCOPES)))).toEqual([])
  })

  it("refuses an agent identity in the router before anything is read", async () => {
    const a = agent()
    await expect(a.buildMissing({ projectId: "nope" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(a.buildMissing({ projectId: "nope", dryRun: false })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(a.acceptScreen({ projectId: "nope", screen: S })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(a.unacceptScreen({ projectId: "nope", screen: S })).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(a.noteScreen({ projectId: "nope", screen: S, text: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("takes only a real screen key and bounded text", async () => {
    await expect(owner().acceptScreen({ projectId: "p1", screen: "orders" as never })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().noteScreen({ projectId: "p1", screen: S, text: "" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().noteScreen({ projectId: "p1", screen: S, text: "x".repeat(1001) })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().buildMissing({ projectId: "p1", extra: 1 } as never)).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
})

describe("the owner's flow", () => {
  beforeEach(async () => {
    state.tasks.clear()
    state.created.length = 0
    kv.data.clear()
    state.store = new AssetStore({ roots: () => ({ assets: join(root, "assets"), staging: join(root, "staging") }), repo: createMemoryAssetRepository() })
    rmSync(join(root, ".gora"), { recursive: true, force: true })
    kv.data.set("structure.mode.v1:p1", JSON.stringify({ enabled: true }))
    await writeDesignFile(root, "brand.json", canon("brand", brandFixture()))
    await writeDesignFile(root, "components/button.json", canon("component", componentFixture()))
    await writeDesignFile(root, "screens/web/orders.list.json", canon("screen", screenFixture("orders.list", { data: [], source: { file: "src/orders.tsx" } })))
  })

  it("is refused while the structure switch is off", async () => {
    kv.data.set("structure.mode.v1:p1", JSON.stringify({ enabled: false }))
    await expect(owner().buildMissing({ projectId: "p1" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
    await expect(owner().acceptScreen({ projectId: "p1", screen: S })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
  })

  it("buildMissing shows the plan by default and makes the tasks only with dryRun:false, once", async () => {
    const loaded = await readDesignModel(root)
    approveStage("p1", "brand", loaded, 10, kv)
    approveStage("p1", "ux", loaded, 10, kv)
    // the design is not committed in a temp folder (not a repository): git cannot say, which is a warning, not a refusal
    const dry = await owner().buildMissing({ projectId: "p1" })
    expect(dry.dryRun).toBe(true)
    expect(dry.tasks.map((t) => t.kind)).toEqual(["base", "screen"])
    expect(state.created).toEqual([])
    const made = await owner().buildMissing({ projectId: "p1", dryRun: false })
    expect(made.dryRun).toBe(false)
    expect(made.tasks.every((t) => t.created === true && t.taskId)).toBe(true)
    expect(state.created).toHaveLength(2)
    expect(state.created[1].dependsOn).toEqual([made.tasks[0]!.taskId])
    expect(state.created[1].scopePaths).toEqual(["src/orders.tsx"])
    const again = await owner().buildMissing({ projectId: "p1", dryRun: false })
    expect(state.created).toHaveLength(2)
    expect(again.tasks.every((t) => t.created === false)).toBe(true)
  })

  it("accept, comment, unaccept and the shots and notes a screen shows", async () => {
    saveScan("p1", { ...emptyDesignScan(9), stacks: ["react-router"], routes: [{ id: "r1", app: "web", route: "/orders", file: "src/orders.tsx", kind: "react-router", confidence: "high" }] }, kv)
    // not built-with-pictures yet: a clear refusal
    await expect(owner().acceptScreen({ projectId: "p1", screen: S })).rejects.toMatchObject({ code: "PRECONDITION_FAILED", message: expect.stringMatching(/no pictures/) })
    // a picture arrives the way the agent tool attaches it
    const dir = join(root, "preview-fixture")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "shot.png")
    writeFileSync(file, PNG)
    const asset = state.store.createFromFileSync({ kind: "design-shot", ownerType: "project", ownerId: "p1", sourcePath: file })
    kv.data.set("design.shots.v1:p1", JSON.stringify({ shots: [{ id: "shot-aaaaaa11", screen: S, state: "ready", viewport: "desktop", theme: "light", assetId: asset.id, sha256: asset.sha256, bytes: PNG.length, mime: "image/png", at: 5, by: "chat-1" }] }))

    const shots = await owner().screenShots({ projectId: "p1", screen: S })
    expect(shots).toEqual([expect.objectContaining({ id: "shot-aaaaaa11", state: "ready", viewport: "desktop", theme: "light", url: `gora-asset://${asset.id}` })])
    expect(JSON.stringify(shots)).not.toContain("/assets/") // an address, never a server path

    const accepted = await owner().acceptScreen({ projectId: "p1", screen: S, comment: "looks right", seenShotIds: ["shot-aaaaaa11"] })
    expect(accepted.screen).toMatchObject({ status: "accepted", acceptance: "valid", shots: 1, thumbnail: `gora-asset://${asset.id}` })
    expect((await owner().get({ projectId: "p1" })).pipeline.screens[0]).toMatchObject({ key: S, status: "accepted" })

    const note = await owner().noteScreen({ projectId: "p1", screen: S, text: "check the dark theme too" })
    expect(note.note).toMatchObject({ kind: "comment", text: "check the dark theme too" })
    const back = await owner().unacceptScreen({ projectId: "p1", screen: S, comment: "the empty state is missing" })
    expect(back).toMatchObject({ wasAccepted: true, screen: { status: "built", acceptance: "none" } })
    expect((await owner().screenNotes({ projectId: "p1", screen: S })).map((n) => [n.kind, n.text])).toEqual([
      ["accepted", "looks right"], ["comment", "check the dark theme too"], ["unaccepted", "the empty state is missing"],
    ])
    await expect(owner().noteScreen({ projectId: "p1", screen: "screen:web/nope", text: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("a picture whose file vanished is dropped from the list the screen shows", async () => {
    const file = join(root, "gone.png")
    writeFileSync(file, PNG)
    const asset = state.store.createFromFileSync({ kind: "design-shot", ownerType: "project", ownerId: "p1", sourcePath: file })
    kv.data.set("design.shots.v1:p1", JSON.stringify({ shots: [{ id: "shot-bbbbbb22", screen: S, state: "ready", viewport: "phone", theme: "dark", assetId: asset.id, sha256: asset.sha256, bytes: 5, mime: "image/png", at: 1, by: "c" }] }))
    expect(await owner().screenShots({ projectId: "p1", screen: S })).toHaveLength(1)
    state.store.remove(asset.id)
    expect(await owner().screenShots({ projectId: "p1", screen: S })).toEqual([])
  })

  it("impact answers for a design key and says plainly when the key is unknown", async () => {
    const out = await owner().impact({ projectId: "p1", key: "component:button" })
    expect(out.groups.screens.map((h) => h.key)).toEqual([S])
    expect(out.total).toBe(1)
    await expect(owner().impact({ projectId: "p1", key: "component:nope" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(owner().impact({ projectId: "p1", key: "gibberish" })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
})
