/**
 * Desktop halves of split procedures (server-runtime slice S16) against a
 * fake server client, an in-memory implementation of the resumable upload
 * API and test NativeOps: a cancelled picker answers the procedure's own
 * "cancelled" shape without a server call; a picked file is uploaded in
 * chunks (resuming after a failed chunk) and the server procedure receives
 * ids only; a Mac path never travels as a project cwd; the MCP OAuth flow is
 * server-owned and its callback is relayed by id; provider login forwards ids
 * and opens the URL on the Mac without touching Mac credentials. Plain vitest.
 */
import { TRPCError } from "@trpc/server"
import { getErrorShape } from "@trpc/server/unstable-core-do-not-import"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"
import type { RouteClass } from "../../../shared/route-manifest"
import { createLocalRendererContext, publicProcedure, router } from "../../lib/trpc"
import { getAppRouteManifest } from "../../lib/trpc/route-manifest"
import { createTestNativeOps } from "../../runtime/testing"
import type { ServerConnectionState } from "../client"
import { createDesktopFacadeRouter, FACADE_CAUSE, type FacadeServerClient } from "../facade-router"
import { buildSplitProcedures, IMPLEMENTED_SPLIT_PROCEDURES, pendingSplitProcedures, relayMcpOAuthCallback } from "../split"
import type { SplitDeps } from "../split"

const MAC_HOME = "/Users/owner"
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

// ── A local router with the split procedures (types as in the app router) ──
const unused = () => {
  throw new Error("the local half must not run in server mode")
}
const localRouter = router({
  projects: router({
    openFolder: publicProcedure.input(z.object({ path: z.string() }).optional()).mutation(unused),
    locateAndAddProject: publicProcedure.input(z.object({ expectedOwner: z.string(), expectedRepo: z.string(), path: z.string().optional() })).mutation(unused),
    pickCloneDestination: publicProcedure.input(z.object({ suggestedName: z.string(), destination: z.string().optional() })).mutation(unused),
    uploadIcon: publicProcedure.input(z.object({ id: z.string(), uploadId: z.string().optional() })).mutation(unused),
    create: publicProcedure.input(z.object({ path: z.string() })).mutation(unused),
    importFromMac: publicProcedure.input(z.object({ key: z.string(), name: z.string().optional() })).mutation(unused),
    importProgress: publicProcedure.input(z.object({ key: z.string() })).query(unused),
  }),
  chats: router({ exportChat: publicProcedure.input(z.object({ chatId: z.string() })).query(unused) }),
  claude: router({
    startMcpOAuth: publicProcedure.input(z.object({ serverName: z.string(), projectPath: z.string() })).mutation(unused),
    getMcpAuthStatus: publicProcedure.input(z.object({ serverName: z.string(), projectPath: z.string() })).query(unused),
  }),
  providerConnect: router({
    openUrl: publicProcedure.input(z.object({ id: z.string(), index: z.number().int().min(0).max(7).default(0) })).mutation(unused),
  }),
  diary: router({
    markdownImport: publicProcedure.input(z.object({ spaceId: z.string().optional() })).mutation(unused),
    markdownExport: publicProcedure.input(z.object({ entryId: z.string().optional(), spaceId: z.string().optional() })).mutation(unused),
    addAttachment: publicProcedure.input(z.any()).mutation(unused),
  }),
  spaceLibrary: router({
    sourcesImport: publicProcedure.input(z.object({ spaceId: z.string() })).mutation(unused),
    sourceOpen: publicProcedure.input(z.object({ id: z.string() })).mutation(unused),
  }),
  changes: router({ createPR: publicProcedure.input(z.object({ worktreePath: z.string() })).mutation(unused) }),
  macMirror: router({
    scan: publicProcedure.input(z.object({ requestId: z.string() })).mutation(unused),
    approve: publicProcedure.input(z.object({ requestId: z.string() })).mutation(unused),
  }),
})

const manifest: Record<string, RouteClass> = {
  "projects.openFolder": "split",
  "projects.locateAndAddProject": "split",
  "projects.pickCloneDestination": "split",
  "projects.uploadIcon": "split",
  "projects.create": "server",
  "projects.importFromMac": "split",
  "projects.importProgress": "split",
  "macMirror.scan": "split",
  "macMirror.approve": "split",
  "chats.exportChat": "split",
  "claude.startMcpOAuth": "split",
  "claude.getMcpAuthStatus": "split",
  "providerConnect.openUrl": "split",
  "diary.markdownImport": "split",
  "diary.markdownExport": "split",
  "diary.addAttachment": "split",
  "spaceLibrary.sourcesImport": "split",
  "spaceLibrary.sourceOpen": "split",
  "changes.createPR": "split",
}

// ── Fake server: tRPC client + upload/asset HTTP ──────────────────────────
interface Call {
  kind: "query" | "mutation"
  path: string
  input: unknown
}

interface StagedUpload {
  id: string
  kind: string
  ownerType: string
  ownerId: string
  name: string
  size: number
  sha256: string
  received: Buffer
  committed: boolean
}

class FakeServer {
  calls: Call[] = []
  http: Array<{ method: string; path: string; range?: string }> = []
  uploads = new Map<string, StagedUpload>()
  assets = new Map<string, { id: string; name: string; mime: string; size: number; bytes: Buffer; kind: string; ownerType: string; ownerId: string }>()
  /** PUT requests to fail with a network error (by 0-based index of PUT calls). */
  failPuts = new Set<number>()
  putCount = 0
  responders: Record<string, (input: unknown) => unknown> = {}
  state: ServerConnectionState = "connected"
  oauthFlows = new Map<string, { status: "pending" | "success" | "error"; error?: string }>()

  readonly client: FacadeServerClient = {
    getState: () => this.state,
    getLastError: () => null,
    query: async (path, input) => this.handle("query", path, input),
    mutation: async (path, input) => this.handle("mutation", path, input),
    subscription: () => {
      throw new Error("not used")
    },
  }

  private async handle(kind: Call["kind"], path: string, input: unknown): Promise<unknown> {
    this.calls.push({ kind, path, input })
    if (path === "assets.get") {
      const asset = this.assets.get((input as { id: string }).id)
      return asset ? { id: asset.id, name: asset.name, mime: asset.mime, size: asset.size, kind: asset.kind, ownerType: asset.ownerType, ownerId: asset.ownerId, url: `gora-asset://${asset.id}` } : null
    }
    if (path === "claude.beginMcpOAuth") {
      this.oauthFlows.set("state-1", { status: "pending" })
      return { success: true, authUrl: "https://auth.example/authorize?state=state-1", state: "state-1" }
    }
    if (path === "claude.completeMcpOAuth") {
      const { state } = input as { code: string; state: string }
      const flow = this.oauthFlows.get(state)
      if (!flow || flow.status !== "pending") return { accepted: false }
      this.oauthFlows.set(state, { status: "success" })
      return { accepted: true }
    }
    if (path === "claude.getMcpOAuthFlow") {
      return this.oauthFlows.get((input as { state: string }).state) ?? { status: "unknown" }
    }
    const responder = this.responders[path]
    if (!responder) throw new Error(`fake server: no responder for ${path}`)
    return responder(input)
  }

  readonly fetchResource: SplitDeps["fetchResource"] = async (path, init = {}) => {
    const method = init.method ?? "GET"
    const headers = init.headers ?? {}
    this.http.push({ method, path, range: headers["content-range"] })
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

    if (path === "/uploads" && method === "POST") {
      const body = JSON.parse(String(init.body)) as Omit<StagedUpload, "id" | "received" | "committed">
      expect(body.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(body.size).toBeGreaterThan(0)
      for (const upload of this.uploads.values()) {
        if (upload.sha256 === body.sha256 && upload.ownerType === body.ownerType && upload.ownerId === body.ownerId && upload.kind === body.kind) {
          return json(upload.committed ? 200 : 201, { uploadId: upload.id, received: upload.received.length, size: upload.size, committedAssetId: upload.committed ? upload.id : null })
        }
      }
      const id = `u${(this.uploads.size + 1).toString(36).padStart(7, "0")}`
      this.uploads.set(id, { ...body, id, received: Buffer.alloc(0), committed: false })
      return json(201, { uploadId: id, received: 0, size: body.size, committedAssetId: null })
    }
    const match = /^\/uploads\/([a-z0-9]+)(\/commit)?$/.exec(path)
    if (match) {
      const upload = this.uploads.get(match[1]!)
      if (!upload) return json(404, { error: "not_found" })
      if (match[2]) {
        if (upload.received.length !== upload.size) return json(409, { error: "incomplete", received: upload.received.length, size: upload.size })
        if (sha(upload.received) !== upload.sha256) return json(400, { error: "sha256_mismatch" })
        upload.committed = true
        const asset = { id: upload.id, name: upload.name, mime: "application/octet-stream", size: upload.size, bytes: upload.received, kind: upload.kind, ownerType: upload.ownerType, ownerId: upload.ownerId }
        this.assets.set(upload.id, asset)
        return json(200, { uploadId: upload.id, received: upload.size, size: upload.size, committedAssetId: upload.id, asset: { id: asset.id, name: asset.name, mime: asset.mime, size: asset.size, kind: asset.kind, ownerType: asset.ownerType, ownerId: asset.ownerId, url: `gora-asset://${asset.id}` } })
      }
      if (method === "GET") return json(200, { uploadId: upload.id, received: upload.received.length, size: upload.size, committedAssetId: upload.committed ? upload.id : null })
      if (method === "PUT") {
        const index = this.putCount++
        if (this.failPuts.has(index)) throw new TypeError("fetch failed")
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers["content-range"] ?? "")
        if (!range) return json(400, { error: "invalid_content_range" })
        const start = Number(range[1])
        if (start !== upload.received.length) return json(409, { error: "range_mismatch", received: upload.received.length })
        const chunk = Buffer.from(init.body as Buffer)
        if (chunk.length !== Number(range[2]) - start + 1) return json(400, { error: "length_mismatch" })
        upload.received = Buffer.concat([upload.received, chunk])
        return json(200, { uploadId: upload.id, received: upload.received.length, size: upload.size, committedAssetId: null })
      }
    }
    const assetMatch = /^\/assets\/([a-z0-9]+)$/.exec(path)
    if (assetMatch && method === "GET") {
      const asset = this.assets.get(assetMatch[1]!)
      if (!asset) return json(404, { error: "not_found" })
      return new Response(new Uint8Array(asset.bytes), { status: 200, headers: { "content-type": asset.mime, "content-length": String(asset.size) } })
    }
    return json(404, { error: "not_found" })
  }

  /** Inputs of every tRPC call, serialized (for "never a Mac path" assertions). */
  serializedInputs(): string {
    return JSON.stringify(this.calls.map((call) => call.input ?? null))
  }
}

// ── Harness ──────────────────────────────────────────────────────────────
let tmp: string
let server: FakeServer
let picked: string[] | null
let pickedDirectory: string | null
let savedTo: string | null
const opened: string[] = []
const openedPaths: string[] = []
let deps: SplitDeps

function facade() {
  return createDesktopFacadeRouter({
    localRouter,
    target: { kind: "server", serverId: "srv", profileId: "prof", deviceId: "dev", baseUrl: "http://127.0.0.1:4820", protocolVersion: 1 },
    serverClient: server.client,
    manifest,
    splitProcedures: buildSplitProcedures(deps),
    log: () => {},
  })
}

const ctx = () => createLocalRendererContext({ getWindow: () => null, windowId: 7 })
const caller = () => facade().createCaller(ctx())

function shapeOf(error: unknown) {
  expect(error).toBeInstanceOf(TRPCError)
  return getErrorShape({ config: facade()._def._config, error: error as TRPCError, type: "mutation", path: "x", input: undefined, ctx: undefined }) as {
    message: string
    data: Record<string, unknown>
  }
}

function macFile(name: string, bytes: Buffer): string {
  const dir = join(tmp, "Users", "owner", "Pictures")
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  writeFileSync(path, bytes)
  return path
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "gora-s16-split-"))
  server = new FakeServer()
  picked = null
  pickedDirectory = null
  savedTo = null
  opened.length = 0
  openedPaths.length = 0
  deps = {
    client: server.client,
    fetchResource: server.fetchResource,
    native: createTestNativeOps({
      pickFiles: async () => picked,
      pickDirectory: async () => pickedDirectory,
      saveFile: async () => savedTo,
      openExternal: async (url) => {
        opened.push(url)
      },
      openPath: async (path) => {
        openedPaths.push(path)
      },
    }),
    cacheDir: join(tmp, "userData", "cache", "assets", "srv"),
    log: () => {},
    timing: { oauthPollMs: 5, oauthTimeoutMs: 2_000, uploadChunkBytes: 64 * 1024 },
  }
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

describe("split registry", () => {
  it("implements every split path of the real manifest", () => {
    expect(pendingSplitProcedures(getAppRouteManifest())).toEqual([])
    expect(IMPLEMENTED_SPLIT_PROCEDURES.size).toBe(23)
  })

  it("mounts the desktop halves under the local router's paths with matching types", () => {
    const built = facade()
    const original = localRouter._def.procedures as unknown as Record<string, { _def: { type: string } }>
    const mounted = built._def.procedures as unknown as Record<string, { _def: { type: string } }>
    expect(Object.keys(mounted).sort()).toEqual(Object.keys(original).sort())
    for (const path of Object.keys(original)) expect(mounted[path]!._def.type, path).toBe(original[path]!._def.type)
  })
})

describe("macMirror: the approval card's desktop halves", () => {
  const REQUEST = "req-1"
  /** A Mac project folder with a secret, a key file, a config with a key, dependencies and normal files. */
  function mirrorFolder(): string {
    const folder = join(tmp, "Users", "owner", "code", "app")
    mkdirSync(join(folder, "src"), { recursive: true })
    mkdirSync(join(folder, "node_modules", "dep"), { recursive: true })
    mkdirSync(join(folder, ".aws"), { recursive: true })
    writeFileSync(join(folder, "src", "index.ts"), "export const a = 1\n")
    writeFileSync(join(folder, "README.md"), "# app\n")
    writeFileSync(join(folder, ".env"), "TOKEN=1\n")
    writeFileSync(join(folder, "server.pem"), "-----BEGIN-----\n")
    writeFileSync(join(folder, ".aws", "credentials"), "x\n")
    writeFileSync(join(folder, "settings.json"), JSON.stringify({ key: "sk-ant-" + "a".repeat(40) }))
    writeFileSync(join(folder, "node_modules", "dep", "index.js"), "1")
    return folder
  }
  const view = (folder: string, status = "awaiting") => ({ id: REQUEST, macRoot: folder, name: "app", status, createdAt: 1, projectId: null, error: null, scan: null })

  it("scan: reads the Mac path from the server's request, counts what travels, lists the secret-like files by name only", async () => {
    const folder = mirrorFolder()
    server.responders["macMirror.request"] = () => view(folder)
    server.responders["macMirror.recordScan"] = () => ({})
    const result = (await caller().macMirror.scan({ requestId: REQUEST })) as { summary: { files: number; skippedSecrets: string[] } }
    expect(result.summary.files).toBe(2)
    expect([...result.summary.skippedSecrets].sort()).toEqual([".aws/", ".env", "server.pem", "settings.json"])
    expect(server.calls.map((call) => call.path)).toEqual(["macMirror.request", "macMirror.recordScan"])
    // names only: no content, and no Mac path goes up
    expect(server.serializedInputs()).not.toContain("sk-ant")
    expect(server.serializedInputs()).not.toContain(tmp)
  })

  it("approve: packs without secrets and dependencies, tells the server first, uploads, completes and polls", async () => {
    const folder = mirrorFolder()
    server.responders["macMirror.request"] = () => view(folder)
    server.responders["macMirror.begin"] = () => ({ macRoot: folder, name: "app" })
    server.responders["macMirror.complete"] = () => ({ ...view(folder, "working"), id: REQUEST })
    server.responders["macMirror.completeStatus"] = () => ({ ...view(folder, "done"), projectId: "p-new" })
    const done = (await caller().macMirror.approve({ requestId: REQUEST })) as { status: string; projectId: string }
    expect(done).toMatchObject({ status: "done", projectId: "p-new" })
    expect(server.calls.map((call) => call.path)).toEqual(["macMirror.request", "macMirror.begin", "macMirror.complete", "macMirror.completeStatus"])
    const [asset] = [...server.assets.values()]
    expect(asset).toMatchObject({ kind: "project-import", ownerType: "project-import" })
    expect(server.calls[2]!.input).toEqual({ requestId: REQUEST, uploadId: asset!.id, deviceId: "" })
    expect(server.serializedInputs()).not.toContain(tmp)
    const { extractTarGz } = await import("../../lib/projects/tar")
    const archive = join(tmp, "received.tar.gz")
    writeFileSync(archive, asset!.bytes)
    const unpacked = join(tmp, "unpacked")
    mkdirSync(unpacked)
    await extractTarGz(archive, unpacked)
    expect(readFileSync(join(unpacked, "src", "index.ts"), "utf8")).toContain("export")
    for (const name of [".env", "server.pem", ".aws", "settings.json", "node_modules"]) expect(existsSync(join(unpacked, name)), name).toBe(false)
  })

  it("approve: a request that is not awaiting (declined, already working) uploads nothing and never tells the server it was approved", async () => {
    const folder = mirrorFolder()
    for (const status of ["declined", "working", "done"]) {
      server.calls.length = 0
      server.responders["macMirror.request"] = () => view(folder, status)
      await expect(caller().macMirror.approve({ requestId: REQUEST })).rejects.toThrow()
      expect(server.calls.map((call) => call.path)).toEqual(["macMirror.request"])
    }
    expect(server.http).toEqual([])
  })

  it("approve: a folder that cannot be packed leaves the request awaiting (begin was never sent)", async () => {
    server.responders["macMirror.request"] = () => view(join(tmp, "Users", "owner", "gone"))
    await expect(caller().macMirror.approve({ requestId: REQUEST })).rejects.toThrow()
    expect(server.calls.map((call) => call.path)).toEqual(["macMirror.request"])
    expect(server.http).toEqual([])
  })

  it("approve: a failure after the approval is reported to the server", async () => {
    const folder = mirrorFolder()
    server.responders["macMirror.request"] = () => view(folder)
    server.responders["macMirror.begin"] = () => ({ macRoot: folder, name: "app" })
    server.responders["macMirror.complete"] = () => { throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "boom" }) }
    server.responders["macMirror.fail"] = () => ({ ok: true })
    await expect(caller().macMirror.approve({ requestId: REQUEST })).rejects.toThrow()
    expect(server.calls.map((call) => call.path)).toEqual(["macMirror.request", "macMirror.begin", "macMirror.complete", "macMirror.fail"])
  })
})

describe("pickers", () => {
  it("cancelled icon picker → null, no upload, no server call", async () => {
    picked = null
    expect(await caller().projects.uploadIcon({ id: "p1" })).toBeNull()
    expect(server.calls).toEqual([])
    expect(server.http).toEqual([])
  })

  it("cancelled attachment picker → {canceled:true} without a server call", async () => {
    const result = (await caller().diary.addAttachment({ entryId: "e1", pick: true })) as { canceled: boolean }
    expect(result).toEqual({ canceled: true, attachments: [] })
    expect(server.calls).toEqual([])
    expect(server.http).toEqual([])
  })

  it("cancelled source picker and Markdown import/export → cancelled shapes, no server mutation", async () => {
    expect(await caller().spaceLibrary.sourcesImport({ spaceId: "s1" })).toEqual({ canceled: true, items: [], errors: [] })
    expect(await caller().diary.markdownImport({ spaceId: "s1" })).toEqual({ canceled: true, entries: [] })
    pickedDirectory = null
    expect(await caller().diary.markdownExport({ spaceId: "s1" })).toEqual({ canceled: true })
    expect(server.calls).toEqual([])
    expect(server.http).toEqual([])
  })

  it("picked icon → chunked upload (resuming after a failed chunk) then projects.uploadIcon with the uploadId only", async () => {
    const bytes = Buffer.alloc(200 * 1024, 7) // 4 chunks of 64 KiB
    const path = macFile("icon.png", bytes)
    picked = [path]
    server.failPuts.add(1) // the second chunk's request dies on the wire
    server.responders["projects.uploadIcon"] = (input) => ({ id: (input as { id: string }).id, iconAssetId: (input as { uploadId: string }).uploadId })

    const result = (await caller().projects.uploadIcon({ id: "p1" })) as { iconAssetId: string }
    const [asset] = [...server.assets.values()]
    expect(asset).toBeDefined()
    expect(result.iconAssetId).toBe(asset!.id)
    expect(asset!.bytes.equals(bytes)).toBe(true)
    expect(asset!.ownerType).toBe("project")
    expect(asset!.ownerId).toBe("p1")
    expect(asset!.kind).toBe("project-icon")
    expect(asset!.name).toBe("icon.png")

    // One failure → status re-sync (GET) → the same offset retried; one commit; one asset.
    const puts = server.http.filter((r) => r.method === "PUT")
    expect(puts).toHaveLength(5)
    expect(puts[1]!.range).toBe(puts[2]!.range)
    expect(server.http.filter((r) => r.method === "GET" && r.path.startsWith("/uploads/"))).toHaveLength(1)
    expect(server.http.filter((r) => r.path.endsWith("/commit"))).toHaveLength(1)
    expect(server.uploads.size).toBe(1)

    expect(server.calls).toEqual([{ kind: "mutation", path: "projects.uploadIcon", input: { id: "p1", uploadId: asset!.id } }])
    expect(server.serializedInputs()).not.toContain(MAC_HOME)
    expect(server.serializedInputs()).not.toContain(tmp)
  })

  it("picked attachments → one upload + diary.addAttachment per file, ids only; a dragged Mac sourcePath is uploaded too", async () => {
    const a = macFile("a.png", Buffer.from("aaaa"))
    const b = macFile("b.mp4", Buffer.from("bbbbbbbb"))
    picked = [a, b]
    server.responders["diary.addAttachment"] = (input) => {
      const { uploadId } = input as { uploadId: string }
      return { canceled: false, added: [{ id: uploadId, url: `gora-asset://${uploadId}` }], attachments: [{ id: uploadId }] }
    }
    const result = (await caller().diary.addAttachment({ entryId: "e1", pick: true })) as { canceled: boolean; added: Array<{ id: string }> }
    expect(result.canceled).toBe(false)
    expect(result.added).toHaveLength(2)
    expect(server.calls.map((c) => c.path)).toEqual(["diary.addAttachment", "diary.addAttachment"])
    for (const call of server.calls) {
      expect(call.input).toMatchObject({ entryId: "e1", uploadId: expect.stringMatching(/^u[a-z0-9]+$/) })
      expect(call.input).not.toHaveProperty("sourcePath")
    }
    for (const asset of server.assets.values()) {
      expect(asset.ownerType).toBe("diary-entry")
      expect(asset.ownerId).toBe("e1")
      expect(asset.kind).toBe("diary-attachment")
    }
    expect(server.serializedInputs()).not.toContain(tmp)

    server.calls.length = 0
    await caller().diary.addAttachment({ entryId: "e1", sourcePath: a, type: "image" })
    // Same bytes for the same owner: the server reported the committed asset
    // (looked up by id, no second asset) and the attach call carries ids only.
    expect(server.calls.map((c) => c.path)).toEqual(["assets.get", "diary.addAttachment"])
    expect(server.calls[1]!.input).toMatchObject({ entryId: "e1", type: "image", uploadId: expect.any(String) })
    expect(server.calls[1]!.input).not.toHaveProperty("sourcePath")
    expect(server.assets.size).toBe(2)
  })

  it("picked sources → upload per file then spaceLibrary.sourcesImport {spaceId, uploadId}", async () => {
    picked = [macFile("notes.txt", Buffer.from("hello"))]
    server.responders["spaceLibrary.sourcesImport"] = (input) => ({ canceled: false, items: [{ id: "src-1", assetId: (input as { uploadId: string }).uploadId }], errors: [] })
    const result = (await caller().spaceLibrary.sourcesImport({ spaceId: "s1" })) as { items: unknown[]; errors: unknown[] }
    expect(result.items).toHaveLength(1)
    expect(result.errors).toEqual([])
    expect(server.calls).toEqual([{ kind: "mutation", path: "spaceLibrary.sourcesImport", input: { spaceId: "s1", uploadId: expect.any(String) } }])
    const [asset] = [...server.assets.values()]
    expect(asset).toMatchObject({ kind: "space-source", ownerType: "space", ownerId: "s1" })
  })
})

describe("project import never sends a Mac path as cwd", () => {
  it("openFolder / locateAndAddProject / pickCloneDestination without a server directory → SERVER_DIRECTORY_REQUIRED, no picker, no server call", async () => {
    pickedDirectory = `${MAC_HOME}/code/repo` // would be the Mac picker's answer; it must never be consulted
    for (const attempt of [
      () => caller().projects.openFolder(),
      () => caller().projects.locateAndAddProject({ expectedOwner: "o", expectedRepo: "r" }),
      () => caller().projects.pickCloneDestination({ suggestedName: "r" }),
    ]) {
      let caught: unknown
      try {
        await attempt()
      } catch (error) {
        caught = error
      }
      const shape = shapeOf(caught)
      expect(shape.data.cause).toBe(FACADE_CAUSE.directoryRequired)
      expect(shape.data.code).toBe("PRECONDITION_FAILED")
      expect(shape.message).toMatch(/нужна папка на сервере/)
    }
    expect(server.calls).toEqual([])
    expect(server.http).toEqual([])
  })

  it("with a server directory the server creates/locates/validates by that path", async () => {
    server.responders["projects.create"] = (input) => ({ id: "p9", path: (input as { path: string }).path })
    server.responders["projects.locateAndAddProject"] = (input) => ({ success: true, project: { path: (input as { path: string }).path } })
    server.responders["projects.listServerDirectories"] = (input) => ({ roots: ["/srv/gora/files/workspaces"], currentPath: (input as { path: string }).path, parentPath: null, items: [] })

    expect(await caller().projects.openFolder({ path: "/srv/gora/files/workspaces/app" })).toEqual({ id: "p9", path: "/srv/gora/files/workspaces/app" })
    expect(await caller().projects.locateAndAddProject({ expectedOwner: "o", expectedRepo: "r", path: "/srv/gora/files/workspaces/r" })).toMatchObject({ success: true })
    expect(await caller().projects.pickCloneDestination({ suggestedName: "r", destination: "/srv/gora/files/workspaces" })).toEqual({
      success: true,
      targetPath: "/srv/gora/files/workspaces/r",
    })
    expect(server.calls.map((c) => c.path)).toEqual(["projects.create", "projects.locateAndAddProject", "projects.listServerDirectories"])
    expect(server.serializedInputs()).not.toContain(MAC_HOME)
  })
})

describe("Markdown import/export", () => {
  it("import reads the file and uploads its confined relative pictures, then the server gets content + {ref, uploadId}", async () => {
    const dir = join(tmp, "Users", "owner", "Notes")
    mkdirSync(join(dir, "img"), { recursive: true })
    writeFileSync(join(dir, "img", "pic.png"), "PNG")
    writeFileSync(join(tmp, "outside.png"), "OUT")
    const md = "# Title\n\n![pic](img/pic.png)\n\n![abs](/etc/passwd)\n\n`![code](img/pic.png)`\n\n![missing](img/none.png)\n"
    writeFileSync(join(dir, "doc.md"), md)
    picked = [join(dir, "doc.md")]
    server.responders["diary.importMarkdownFiles"] = (input) => ({
      canceled: false,
      entries: (input as { files: Array<{ name: string }> }).files.map((f) => ({ entry: { id: "e-" + f.name }, warnings: [] })),
    })
    const result = (await caller().diary.markdownImport({ spaceId: "s1" })) as { canceled: boolean; entries: unknown[] }
    expect(result.canceled).toBe(false)
    expect(result.entries).toHaveLength(1)
    const call = server.calls.find((c) => c.path === "diary.importMarkdownFiles")!
    const input = call.input as { spaceId: string; files: Array<{ name: string; content: string; assets: Array<{ ref: string; uploadId: string }> }> }
    expect(input.spaceId).toBe("s1")
    expect(input.files[0]!.name).toBe("doc.md")
    expect(input.files[0]!.content).toBe(md)
    expect(input.files[0]!.assets).toEqual([{ ref: "img/pic.png", uploadId: expect.any(String) }])
    const asset = server.assets.get(input.files[0]!.assets[0]!.uploadId)!
    expect(asset.bytes.toString()).toBe("PNG")
    expect(asset).toMatchObject({ kind: "diary-attachment", ownerType: "diary-import" })
    expect(server.serializedInputs()).not.toContain(tmp)
  })

  it("export of one entry: bundle from the server, save dialog on the Mac, file written and assets downloaded next to it", async () => {
    server.assets.set("asset0001", { id: "asset0001", name: "photo.jpg", mime: "image/jpeg", size: 3, bytes: Buffer.from("JPG"), kind: "diary-attachment", ownerType: "diary-entry", ownerId: "e1" })
    server.responders["diary.exportMarkdownBundle"] = (input) => {
      const base = (input as { baseName?: string }).baseName ?? "My day"
      return { files: [{ path: `${base}.md`, content: `# My day\n\n![p](assets/${base}/0-photo.jpg)\n`, assets: [{ path: `assets/${base}/0-photo.jpg`, assetId: "asset0001" }] }], warnings: [] }
    }
    const exportDir = join(tmp, "Users", "owner", "Documents")
    mkdirSync(exportDir, { recursive: true })
    savedTo = join(exportDir, "renamed.md")
    const result = (await caller().diary.markdownExport({ entryId: "e1" })) as { canceled: boolean; path: string }
    expect(result).toMatchObject({ canceled: false, success: true, path: savedTo })
    expect(readFileSync(savedTo, "utf8")).toContain("assets/renamed/0-photo.jpg")
    expect(readFileSync(join(exportDir, "assets", "renamed", "0-photo.jpg"), "utf8")).toBe("JPG")
    // Suggested name first (for the dialog), then the bundle for the chosen name.
    expect(server.calls.map((c) => [c.path, (c.input as { baseName?: string }).baseName])).toEqual([
      ["diary.exportMarkdownBundle", undefined],
      ["diary.exportMarkdownBundle", "renamed"],
    ])
    expect(server.http).toEqual([{ method: "GET", path: "/assets/asset0001", range: undefined }])
  })

  it("export of a space: folder picker on the Mac, every file and asset written under it (paths confined)", async () => {
    server.assets.set("asset0002", { id: "asset0002", name: "a.png", mime: "image/png", size: 1, bytes: Buffer.from("A"), kind: "diary-attachment", ownerType: "diary-entry", ownerId: "e2" })
    server.responders["diary.exportMarkdownBundle"] = () => ({
      files: [
        { path: "Work-abcdefgh/Plan-e2.md", content: "![a](assets/Plan-e2/0-a.png)", assets: [{ path: "Work-abcdefgh/assets/Plan-e2/0-a.png", assetId: "asset0002" }] },
        { path: "Loose-e3.md", content: "plain", assets: [] },
      ],
      warnings: ["Attachment is not available on this runtime: file:///old"],
    })
    pickedDirectory = join(tmp, "Users", "owner", "Export")
    const result = (await caller().diary.markdownExport({ spaceId: "s1" })) as { count: number; warnings: string[] }
    expect(result).toMatchObject({ canceled: false, success: true, count: 2, path: pickedDirectory })
    expect(result.warnings).toHaveLength(1)
    expect(readFileSync(join(pickedDirectory, "Work-abcdefgh", "Plan-e2.md"), "utf8")).toContain("0-a.png")
    expect(readFileSync(join(pickedDirectory, "Work-abcdefgh", "assets", "Plan-e2", "0-a.png"), "utf8")).toBe("A")
    expect(existsSync(join(pickedDirectory, "Loose-e3.md"))).toBe(true)

    server.responders["diary.exportMarkdownBundle"] = () => ({ files: [{ path: "../escape.md", content: "x", assets: [] }], warnings: [] })
    await expect(caller().diary.markdownExport({ spaceId: "s1" })).rejects.toThrow(/dot segment|Relative path/)
  })
})

describe("open / reveal by identity", () => {
  it("sourceOpen link → the server answers the URL, the Mac opens it", async () => {
    server.responders["spaceLibrary.sourceOpen"] = () => ({ success: true, opened: false, kind: "link", url: "https://example.com/doc" })
    expect(await caller().spaceLibrary.sourceOpen({ id: "src-l" })).toMatchObject({ success: true, opened: true })
    expect(opened).toEqual(["https://example.com/doc"])
  })

  it("sourceOpen file → downloaded once into the desktop cache and opened there", async () => {
    server.assets.set("asset0003", { id: "asset0003", name: "report.pdf", mime: "application/pdf", size: 4, bytes: Buffer.from("%PDF"), kind: "space-source", ownerType: "space", ownerId: "s1" })
    server.responders["spaceLibrary.sourceOpen"] = () => ({ success: true, opened: false, assetId: "asset0003", url: "gora-asset://asset0003" })
    const first = (await caller().spaceLibrary.sourceOpen({ id: "src-f" })) as { localPath: string }
    expect(first.localPath).toBe(join(deps.cacheDir, "asset0003", "report.pdf"))
    expect(readFileSync(first.localPath, "utf8")).toBe("%PDF")
    expect(openedPaths).toEqual([first.localPath])
    await caller().spaceLibrary.sourceOpen({ id: "src-f" })
    expect(server.http.filter((r) => r.path === "/assets/asset0003")).toHaveLength(1) // cached
    expect(openedPaths).toHaveLength(2)
  })

  it("createPR: git push on the server, compare URL opened on the Mac when the server could not", async () => {
    server.responders["changes.createPR"] = () => ({ success: true, url: "https://github.com/o/r/compare/b?expand=1", opened: false })
    expect(await caller().changes.createPR({ worktreePath: "/srv/gora/files/workspaces/r" })).toEqual({ success: true, url: "https://github.com/o/r/compare/b?expand=1", opened: true })
    expect(opened).toEqual(["https://github.com/o/r/compare/b?expand=1"])
  })

  it("exportChat is answered by the server (the renderer saves the download)", async () => {
    server.responders["chats.exportChat"] = () => ({ format: "markdown", content: "# chat", filename: "chat.md" })
    expect(await caller().chats.exportChat({ chatId: "c1" })).toEqual({ format: "markdown", content: "# chat", filename: "chat.md" })
    expect(server.calls[0]!.input).toEqual({ chatId: "c1", format: "markdown" })
  })
})

describe("server-owned authorization flows", () => {
  it("MCP OAuth: begin on the server, open the URL on the Mac, relay the callback by id, poll the outcome", async () => {
    const pending = caller().claude.startMcpOAuth({ serverName: "linear", projectPath: "/srv/gora/files/workspaces/app" })
    await vi.waitFor(() => expect(opened).toEqual(["https://auth.example/authorize?state=state-1"]))
    // The browser redirected to the Mac's loopback listener; src/main/index.ts relays it.
    expect(await relayMcpOAuthCallback({ client: server.client }, "code-xyz", "state-1")).toEqual({ accepted: true })
    expect(await pending).toEqual({ success: true })
    expect(server.calls[0]).toEqual({ kind: "mutation", path: "claude.beginMcpOAuth", input: { serverName: "linear", projectPath: "/srv/gora/files/workspaces/app" } })
    expect(server.calls.some((c) => c.path === "claude.completeMcpOAuth" && JSON.stringify(c.input) === JSON.stringify({ code: "code-xyz", state: "state-1" }))).toBe(true)
    expect(server.calls.some((c) => c.path === "claude.getMcpOAuthFlow")).toBe(true)
    // An unknown state is reported, not silently accepted.
    expect(await relayMcpOAuthCallback({ client: server.client }, "code-2", "state-unknown")).toEqual({ accepted: false })
  })

  it("MCP OAuth: the server's failure to start is returned as-is", async () => {
    server.client.mutation = async (path, input) => {
      server.calls.push({ kind: "mutation", path, input })
      return { success: false, error: 'MCP server "x" URL not configured' }
    }
    expect(await caller().claude.startMcpOAuth({ serverName: "x", projectPath: "/p" })).toEqual({ success: false, error: 'MCP server "x" URL not configured' })
    expect(opened).toEqual([])
  })

  it("getMcpAuthStatus is the server's answer", async () => {
    server.responders["claude.getMcpAuthStatus"] = () => ({ hasTokens: true, isExpired: false })
    expect(await caller().claude.getMcpAuthStatus({ serverName: "linear", projectPath: "/p" })).toEqual({ hasTokens: true, isExpired: false })
  })

  it("providerConnect.openUrl: the PTY login session lives on the server; the Mac fetches it by id and opens its URL here", async () => {
    // Claude `setup-token` / `codex login --device-auth` run in a PTY on the server (LoginSessionManager there).
    const view = { id: "ls-9", kind: "claude-login", providerKey: "claude-code", title: "Sign in with Claude", command: "claude setup-token", state: "running", output: "", urls: [] as string[], deviceCode: null, error: null, exitCode: null, startedAt: 1, finishedAt: null }
    server.responders["providerConnect.getSession"] = (input) => ((input as { id: string }).id === view.id ? view : null)

    await expect(caller().providerConnect.openUrl({ id: "ls-9" })).rejects.toThrow("No sign-in link yet.")
    await expect(caller().providerConnect.openUrl({ id: "unknown" })).rejects.toThrow("No sign-in link yet.")
    expect(opened).toEqual([])

    view.urls = ["https://claude.com/cai/oauth/authorize?code=true&state=xyz", "https://auth.openai.com/codex/device"]
    expect(await caller().providerConnect.openUrl({ id: "ls-9" })).toEqual({ opened: true })
    expect(await caller().providerConnect.openUrl({ id: "ls-9", index: 1 })).toEqual({ opened: true })
    expect(opened).toEqual(["https://claude.com/cai/oauth/authorize?code=true&state=xyz", "https://auth.openai.com/codex/device"])
    // Only the session id travels; the server is asked for the session, never told a URL to open.
    expect(server.calls.map((c) => [c.kind, c.path, c.input])).toEqual([
      ["query", "providerConnect.getSession", { id: "ls-9" }],
      ["query", "providerConnect.getSession", { id: "unknown" }],
      ["query", "providerConnect.getSession", { id: "ls-9" }],
      ["query", "providerConnect.getSession", { id: "ls-9" }],
    ])
    expect(server.http).toEqual([])

    // Local mode is untouched: the facade hands back the local router itself.
    expect(createDesktopFacadeRouter({ localRouter, target: { kind: "local" }, manifest, log: () => {} })).toBe(localRouter)
  })
})

describe("projects.importFromMac: a Mac folder becomes a server project by upload id only", () => {
  it("cancelled picker → canceled, no upload, no server call", async () => {
    pickedDirectory = null
    expect(await caller().projects.importFromMac({ key: "k0" })).toEqual({ canceled: true })
    expect(server.calls).toEqual([])
    expect(server.http).toEqual([])
  })

  it("packs (without node_modules), uploads a project-import archive, creates from the upload id and polls the status", async () => {
    const folder = join(tmp, "Users", "owner", "code", "my-site")
    mkdirSync(join(folder, "src"), { recursive: true })
    mkdirSync(join(folder, "node_modules", "dep"), { recursive: true })
    writeFileSync(join(folder, "src", "index.html"), "<h1>hi</h1>")
    writeFileSync(join(folder, "node_modules", "dep", "index.js"), "module.exports = 1")
    pickedDirectory = folder
    server.responders["projects.newProjectTarget"] = () => ({ folderName: "my-site", path: "/srv/gora/files/workspaces/my-site", rootLabel: "Проекты", exists: false, error: null })
    server.responders["projects.createNew"] = (input) => ({ opId: "11111111-1111-4111-8111-111111111111", status: "running", stage: "extracting", message: "Распаковываю файлы", percent: null, input })
    server.responders["projects.createStatus"] = () => ({ opId: "11111111-1111-4111-8111-111111111111", status: "done", project: { id: "p-new", name: "my-site", path: "/srv/gora/files/workspaces/my-site" }, path: "/srv/gora/files/workspaces/my-site", folderName: "my-site" })

    const result = await caller().projects.importFromMac({ key: "k1" })
    expect(result).toEqual({ canceled: false, project: { id: "p-new", name: "my-site", path: "/srv/gora/files/workspaces/my-site" } })
    expect(server.calls.map((call) => call.path)).toEqual(["projects.newProjectTarget", "projects.createNew", "projects.createStatus"])
    expect(server.calls[0]!.input).toEqual({ name: "my-site" })
    const [asset] = [...server.assets.values()]
    expect(asset).toMatchObject({ kind: "project-import", ownerType: "project-import" })
    expect(server.calls[1]!.input).toEqual({ name: "my-site", source: { kind: "upload", uploadId: asset!.id }, waitMs: 0 })
    // No Mac path in any server input.
    expect(server.serializedInputs()).not.toContain(tmp)
    expect(server.serializedInputs()).not.toContain("/Users/")

    const { extractTarGz } = await import("../../lib/projects/tar")
    const archive = join(tmp, "received.tar.gz")
    writeFileSync(archive, asset!.bytes)
    const unpacked = join(tmp, "unpacked")
    mkdirSync(unpacked)
    await extractTarGz(archive, unpacked)
    expect(readFileSync(join(unpacked, "src", "index.html"), "utf8")).toBe("<h1>hi</h1>")
    expect(existsSync(join(unpacked, "node_modules"))).toBe(false)
    expect(await caller().projects.importProgress({ key: "k1" })).toMatchObject({ stage: "done" })
  })

  it("a server refusal reaches the renderer as is and is recorded as failed progress", async () => {
    const folder = join(tmp, "Users", "owner", "code", "taken")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "a.txt"), "a")
    pickedDirectory = folder
    server.responders["projects.newProjectTarget"] = () => ({ folderName: "taken", path: "/srv/gora/files/workspaces/taken", rootLabel: "Проекты", exists: false, error: null })
    server.responders["projects.createNew"] = () => {
      throw new TRPCError({ code: "CONFLICT", message: "Папка «taken» уже есть в «Проекты»" })
    }
    await expect(caller().projects.importFromMac({ key: "k2", name: "Taken" })).rejects.toThrow(/уже есть/)
    expect(await caller().projects.importProgress({ key: "k2" })).toMatchObject({ stage: "failed" })
  })

  it("a taken or unusable name is refused before anything is packed or uploaded", async () => {
    const folder = join(tmp, "Users", "owner", "code", "gora")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "a.txt"), "a")
    pickedDirectory = folder
    server.responders["projects.newProjectTarget"] = (input) => (input as { name: string }).name === "gora"
      ? { folderName: "gora", path: "/srv/gora/files/workspaces/gora", rootLabel: "Проекты", exists: true, error: null }
      : { folderName: null, path: null, rootLabel: "Проекты", exists: false, error: "В названии нужны буквы или цифры" }
    await expect(caller().projects.importFromMac({ key: "k3" })).rejects.toThrow("Папка «gora» уже есть в «Проекты». Введите другое название или добавьте её во вкладке «Папка на сервере».")
    await expect(caller().projects.importFromMac({ key: "k4", name: "🚀" })).rejects.toThrow("В названии нужны буквы или цифры")
    expect(server.calls.map((call) => call.path)).toEqual(["projects.newProjectTarget", "projects.newProjectTarget"])
    expect(server.http).toEqual([])
    expect(server.assets.size).toBe(0)
    expect(await caller().projects.importProgress({ key: "k3" })).toMatchObject({ stage: "failed" })
  })
})
