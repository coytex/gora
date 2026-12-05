/**
 * End-to-end: the real built server bundle on a temp profile/HOME at a
 * loopback port, bootstrapped through the one-time code file, then procedures
 * called THROUGH the desktop facade (no SSH; `baseUrl` points at the port).
 * The server bundle needs Electron's Node ABI on this checkout, so:
 *
 *   node scripts/build-server.mjs
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/server-connection/__tests__/server-roundtrip.integration.test.ts
 */
import { TRPCError } from "@trpc/server"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { SERVER_PROTOCOL_VERSION } from "../../../shared/server-protocol"
import { allocateLoopbackPort } from "../tunnel"

const ROOT = process.cwd()
const BUNDLE = join(ROOT, "server-dist", "server.cjs")

type Connection = typeof import("../connection")
type Facade = typeof import("../facade-router")
type Desktop = typeof import("../index")
type Trpc = typeof import("../../lib/trpc")
type Runtime = typeof import("../../runtime")
type Testing = typeof import("../../runtime/testing")

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T>(probe: () => Promise<T | null> | T | null, timeoutMs: number, what: string): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value !== null && value !== undefined && value !== false) return value as T
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await sleep(150)
  }
}

describe.skipIf(!process.versions.electron || !existsSync(BUNDLE))(
  "desktop facade against the real server bundle (loopback, no SSH)",
  () => {
    let tmp: string
    let serverLog = ""
    let server: ChildProcess | null = null
    let port: number
    let baseUrl: string
    let bootstrapCode: string
    let connection: Connection
    let facadeModule: Facade
    let desktop: Desktop
    let trpc: Trpc
    let runtime: ReturnType<Testing["createTestRuntime"]>
    let desktopProfile: string
    let storeModule: typeof import("../store")
    /** What this "Mac's" file picker answers (S16 split procedures). */
    let pickedFiles: string[] | null = null

    /** A store for another (still local) desktop profile under the temp dir. */
    const otherStore = (name: string) =>
      new storeModule.RuntimeTargetStore({ dataDir: join(tmp, name, "data"), secrets: runtime.secrets })

    beforeAll(async () => {
      tmp = mkdtempSync(join(tmpdir(), "gora-s9-roundtrip-"))
      const home = join(tmp, "home")
      const profile = join(tmp, "profile")
      desktopProfile = join(tmp, "desktop")
      mkdirSync(home, { recursive: true })
      mkdirSync(desktopProfile, { recursive: true })
      port = await allocateLoopbackPort()
      baseUrl = `http://127.0.0.1:${port}`

      server = spawn(process.execPath, [BUNDLE, "--profile", profile, "--listen", `127.0.0.1:${port}`], {
        env: {
          HOME: home,
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          LANG: "C.UTF-8",
          ELECTRON_RUN_AS_NODE: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      })
      server.stdout?.on("data", (chunk: Buffer) => {
        serverLog += chunk.toString()
      })
      server.stderr?.on("data", (chunk: Buffer) => {
        serverLog += chunk.toString()
      })

      await waitFor(
        async () => {
          if (server!.exitCode !== null) throw new Error(`server exited early (${server!.exitCode}):\n${serverLog}`)
          try {
            const response = await fetch(`${baseUrl}/health`)
            return response.ok ? true : null
          } catch {
            return null
          }
        },
        60_000,
        "/health",
      )
      const codeFile = join(profile, "bootstrap-code")
      await waitFor(() => (existsSync(codeFile) ? true : null), 10_000, "bootstrap code file")
      bootstrapCode = readFileSync(codeFile, "utf8").trim()
      expect(bootstrapCode.length).toBeGreaterThan(20)

      // The "desktop": an in-memory test runtime on its own temp profile.
      const runtimeModule: Runtime = await import("../../runtime")
      const testing: Testing = await import("../../runtime/testing")
      runtime = testing.createTestRuntime({
        profileRoot: desktopProfile,
        native: testing.createTestNativeOps({ pickFiles: async () => pickedFiles }),
      })
      runtimeModule.installRuntime(runtime)
      connection = await import("../connection")
      storeModule = await import("../store")
      facadeModule = await import("../facade-router")
      desktop = await import("../index")
      trpc = await import("../../lib/trpc")
    }, 90_000)

    afterAll(async () => {
      if (server && server.exitCode === null) {
        const exited = new Promise<void>((resolve) => server!.once("exit", () => resolve()))
        server.kill("SIGTERM")
        await Promise.race([exited, sleep(8_000)])
        if (server.exitCode === null) server.kill("SIGKILL")
      }
      rmSync(tmp, { recursive: true, force: true })
    })

    it("connect(): redeems the bootstrap code and persists an owner-only token outside the target file", async () => {
      const conn = new connection.ServerConnection({ runtime, log: () => {} })
      expect(conn.getActiveTarget()).toEqual({ kind: "local" })

      const result = await conn.connect({ baseUrl, bootstrapCode, deviceLabel: "S9 integration Mac" })
      expect(result.restartRequired).toBe(true)
      expect(result.target).toMatchObject({
        kind: "server",
        baseUrl,
        protocolVersion: SERVER_PROTOCOL_VERSION,
      })
      expect(result.target.serverId).toMatch(/[0-9a-f-]{36}/)
      expect(result.target.profileId).toMatch(/[0-9a-f-]{36}/)
      expect(result.target.deviceId).toMatch(/[0-9a-f-]{36}/)
      expect("token" in result.target).toBe(false)

      const dataDir = join(desktopProfile, "data")
      const targetFile = readFileSync(join(dataDir, "runtime-target.json"), "utf8")
      expect(JSON.parse(targetFile)).toEqual(result.target)
      const token = readFileSync(join(dataDir, "server-connection.token"), "utf8")
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/) // 32 random bytes, base64url
      expect(targetFile).not.toContain(token)
      expect(JSON.stringify(conn.getStatus())).not.toContain(token)
      expect(conn.getStatus()).toMatchObject({ kind: "local", status: "local", restartRequired: true })
      expect(conn.getStatus().configured.kind).toBe("server")

      // Single use: the code file is gone and the code is refused (a second,
      // still-local desktop profile tries it).
      expect(existsSync(join(tmp, "profile", "bootstrap-code"))).toBe(false)
      const again = new connection.ServerConnection({ runtime, log: () => {}, store: otherStore("second-mac") })
      expect(again.getActiveTarget()).toEqual({ kind: "local" })
      await expect(again.connect({ baseUrl, bootstrapCode })).rejects.toMatchObject({ code: "NO_BOOTSTRAP_CODE" })
      // No local agents.db was created for the desktop profile.
      expect(existsSync(join(dataDir, "agents.db"))).toBe(false)
    }, 30_000)

    it("refuses connect() to a non-loopback or ambiguous destination before touching the network", async () => {
      const conn = new connection.ServerConnection({ runtime, log: () => {}, store: otherStore("picky-mac") })
      await expect(conn.connect({ baseUrl: "http://gora.example:4820", bootstrapCode: "x" })).rejects.toMatchObject({
        code: "INVALID_INPUT",
      })
      await expect(conn.connect({ baseUrl, sshHost: "gora.example", bootstrapCode: "x" })).rejects.toMatchObject({
        code: "INVALID_INPUT",
      })
    })

    it("after a restart the facade forwards server procedures, keeps desktop-local ones local, runs split ones in two halves and bridges events", async () => {
      // A fresh connection, as the next launch would create it: the stored
      // target is active now.
      const conn = new connection.ServerConnection({ runtime, log: () => {} })
      const active = conn.getActiveTarget()
      expect(active.kind).toBe("server")
      await conn.start()
      await conn.whenStarted()
      expect(conn.getStatus()).toMatchObject({ kind: "server", status: "connected", restartRequired: false, baseUrl })
      const token = readFileSync(join(desktopProfile, "data", "server-connection.token"), "utf8")

      const localRouter = desktop.createLocalDesktopRouter(conn)
      const facade = facadeModule.createDesktopFacadeRouter({
        localRouter,
        target: active,
        serverClient: conn.getClient()!,
        manifest: desktop.desktopRouteManifest(),
        splitProcedures: desktop.createSplitProcedures(conn, { log: () => {} }),
        log: () => {},
      })
      expect(facade).not.toBe(localRouter)
      const caller = facade.createCaller(trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 }))
      const serialized: string[] = []

      // Server query + mutation (projects.list / projects.create) round-trip.
      // A device may only register directories under the server's approved
      // roots (`<profile>/../files` is one of them); anything else is refused.
      const before = await caller.projects.list()
      expect(Array.isArray(before)).toBe(true)
      const workspaces = join(tmp, "files", "workspaces")
      const projectPath = join(workspaces, "demo-project")
      mkdirSync(projectPath, { recursive: true })
      const created = await caller.projects.create({ path: projectPath, name: "S9 demo" })
      expect(created).toMatchObject({ name: "S9 demo", path: projectPath })
      const after = await caller.projects.list()
      expect(after.some((project) => project.id === created.id)).toBe(true)
      expect(after.length).toBe(before.length + 1)
      serialized.push(JSON.stringify(before), JSON.stringify(created), JSON.stringify(after))
      const macPath = join(tmp, "not-approved")
      mkdirSync(macPath, { recursive: true })
      await expect(caller.projects.create({ path: macPath })).rejects.toMatchObject({ code: "BAD_REQUEST" })
      // The server directory browser (S16) replaces the Mac folder picker.
      const roots = await caller.projects.listServerDirectories()
      expect(roots.items.map((item) => item.path)).toContain(join(tmp, "files"))
      const listing = await caller.projects.listServerDirectories({ path: workspaces })
      expect(listing.items.map((item) => item.name)).toEqual(["demo-project"])
      await expect(caller.projects.listServerDirectories({ path: macPath })).rejects.toMatchObject({ code: "BAD_REQUEST" })
      mkdirSync(join(workspaces, "second"), { recursive: true })
      const viaBrowser = await caller.projects.openFolder({ path: join(workspaces, "second") })
      expect(viaBrowser).toMatchObject({ path: join(workspaces, "second") })
      serialized.push(JSON.stringify(roots), JSON.stringify(listing), JSON.stringify(viaBrowser))

      // The server-owned identity: the device bootstrapped above.
      const whoami = (await caller.runtimeTarget.whoami()) as { identity: { kind: string; deviceId: string }; serverId: string }
      expect(whoami.identity).toEqual({ kind: "device", deviceId: active.kind === "server" ? active.deviceId : "" })
      expect(whoami.serverId).toBe(active.kind === "server" ? active.serverId : "")
      const devices = (await caller.runtimeTarget.listDevices()) as Array<{ id: string; label: string; current: boolean }>
      expect(devices.find((device) => device.current)?.label).toBe("S9 integration Mac")
      serialized.push(JSON.stringify(whoami), JSON.stringify(devices))

      // Subscription forwarded over the WebSocket: runtime.events replays first.
      const events = (await caller.runtimeTarget.serverEvents({ afterSeq: 0 })) as {
        subscribe(observer: { next(value: unknown): void; error(error: unknown): void }): { unsubscribe(): void }
      }
      const first = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("no replay from runtime.events")), 15_000)
        const subscription = events.subscribe({
          next: (value) => {
            clearTimeout(timer)
            subscription.unsubscribe()
            resolve(value as Record<string, unknown>)
          },
          error: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        })
      })
      expect(first.type).toBe("replay")
      expect(typeof first.lastSeq).toBe("number")
      serialized.push(JSON.stringify(first))

      // Desktop-local procedures run here (no server involved).
      expect(await caller.projects.getLaunchDirectory()).toBeNull()
      const status = await caller.runtimeTarget.getTarget()
      expect(status).toMatchObject({ kind: "server", status: "connected" })
      serialized.push(JSON.stringify(status))
      const capabilities = await caller.runtimeTarget.getCapabilities()
      expect(capabilities.unavailableProcedures).toEqual([])
      expect(capabilities.serverDirectoryBrowser).toBe(true)
      expect(capabilities.localDatabase).toBe(false)

      // Split procedures (S16): the Mac folder picker is never shown for a
      // server target; without a server directory the call is refused.
      let caught: unknown
      try {
        await caller.projects.openFolder()
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(TRPCError)
      const shape = facade._def._config.errorFormatter({
        error: caught as never,
        type: "mutation",
        path: "projects.openFolder",
        input: undefined,
        ctx: undefined,
        shape: { message: (caught as Error).message, code: -32012, data: { code: "PRECONDITION_FAILED", httpStatus: 412 } },
      }) as { data: Record<string, unknown> }
      expect(shape.data.cause).toBe("SERVER_DIRECTORY_REQUIRED")
      serialized.push(JSON.stringify(shape))

      // Upload-then-attach round trip: the picker runs on this "Mac", the bytes
      // go up through POST/PUT/commit /uploads, and the server attaches by id.
      const entry = await caller.diary.entriesCreate({ title: "S16 entry", contentMarkdown: "with a picture" })
      const picture = join(tmp, "Users-owner-Pictures", "shot.png")
      mkdirSync(join(tmp, "Users-owner-Pictures"), { recursive: true })
      const pictureBytes = Buffer.alloc(300 * 1024 + 17, 0x5a)
      writeFileSync(picture, pictureBytes)
      pickedFiles = [picture]
      const attached = (await caller.diary.addAttachment({ entryId: entry.id, pick: true })) as {
        canceled: boolean
        added: Array<{ id: string; url: string; name: string; size: number }>
      }
      pickedFiles = null
      expect(attached.canceled).toBe(false)
      expect(attached.added).toHaveLength(1)
      const attachment = attached.added[0]!
      expect(attachment.url).toBe(`gora-asset://${attachment.id}`)
      expect(attachment).toMatchObject({ name: "shot.png", size: pictureBytes.length })
      const asset = await caller.assets.get({ id: attachment.id })
      expect(asset).toMatchObject({ kind: "diary-attachment", ownerType: "diary-entry", ownerId: entry.id, size: pictureBytes.length, external: false })
      // The bytes are on the server and come back by id, token added inside the connection.
      const download = await conn.fetchServerResource(`/assets/${attachment.id}`, { headers: { range: "bytes=0-9" } })
      expect(download.status).toBe(206)
      expect(Buffer.from(await download.arrayBuffer()).equals(pictureBytes.subarray(0, 10))).toBe(true)
      const stored = await caller.diary.entriesGet({ id: entry.id })
      expect(JSON.stringify(stored)).toContain(`gora-asset://${attachment.id}`)
      // The Mac path never reached the server (project cwd, attachment or otherwise).
      expect(serverLog).not.toContain(picture)
      serialized.push(JSON.stringify(attached), JSON.stringify(asset))
      // A cancelled picker asks nothing of the server.
      expect(await caller.diary.addAttachment({ entryId: entry.id, pick: true })).toMatchObject({ canceled: true })
      // A device may not hand the server a path.
      await expect(
        conn.getClient()!.mutation("diary.addAttachment", { entryId: entry.id, sourcePath: picture }),
      ).rejects.toMatchObject({ data: { code: "BAD_REQUEST" } })

      // The events bridge republishes server events on the desktop sink.
      const seen: Array<{ channel: string; payload: unknown }> = []
      const unsubscribe = runtime.events.subscribe((event) => seen.push({ channel: event.channel, payload: event.payload }))
      await caller.habits.create({ name: "S9 habit" })
      await waitFor(() => (seen.some((e) => e.channel === "life:changed") ? true : null), 15_000, "life:changed on the desktop sink")
      unsubscribe()
      const lifeEvent = seen.find((e) => e.channel === "life:changed")!
      expect(lifeEvent.payload).toMatchObject({ domain: "habits" })
      expect(conn.getEventsBridge()?.getPublishedCount()).toBeGreaterThan(0)
      serialized.push(JSON.stringify(seen))

      // The token never appears in anything that crossed the facade.
      for (const text of serialized) expect(text).not.toContain(token)
      expect(serverLog).not.toContain(token)

      // Disconnect: viewer detached, nothing cancelled, files gone, applies on restart.
      const after2 = await conn.disconnect()
      expect(after2.configured).toEqual({ kind: "local" })
      expect(after2.restartRequired).toBe(true)
      expect(existsSync(join(desktopProfile, "data", "server-connection.token"))).toBe(false)
      expect(existsSync(join(desktopProfile, "data", "runtime-target.json"))).toBe(false)
      expect(serverLog).not.toMatch(/runs\.cancel/)
      expect(existsSync(join(desktopProfile, "data", "agents.db"))).toBe(false)
      await conn.shutdown()
    }, 60_000)
  },
)
