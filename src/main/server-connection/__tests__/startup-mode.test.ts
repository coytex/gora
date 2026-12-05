/**
 * Post-cutover startup (server-runtime 5.2): a local target whose profile is
 * fenced by a verified transfer starts in the "fenced" mode — no local
 * database, no exit, connect screen — a server target stays "server" whatever
 * the fence says, and an unfenced local target is unchanged. The registry
 * gate and the desktop facade refuse every domain procedure in that mode.
 * Plain vitest (no SQLite): `bunx vitest run src/main/server-connection`.
 */
import { TRPCError } from "@trpc/server"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { RouteClass } from "../../../shared/route-manifest"
import { createLocalRendererContext, procedureErrorDataFromError, publicProcedure, router } from "../../lib/trpc"
import { writeTransferFence, type TransferFence } from "../../lib/transfer/fence"
import { createTestRuntime } from "../../runtime/testing"
import { ServerConnection } from "../connection"
import { createDesktopFacadeRouter, FACADE_CAUSE } from "../facade-router"
import {
  assertLocalRuntimeTarget,
  getProfileFence,
  isLocalDatabaseAvailable,
  isProfileFenced,
  isServerRuntimeTarget,
  registerActiveRuntimeTarget,
} from "../registry"
import { decideStartupMode, startupModeHasLocalDatabase } from "../startup-mode"
import { RuntimeTargetStore, type ServerRuntimeTarget } from "../store"

const FENCE: TransferFence = {
  version: 1,
  transferId: "t-2026-10-16-0001",
  fencedAt: 1_792_000_000_000,
  reason: "verified profile transfer cutover",
}
const SERVER: ServerRuntimeTarget = {
  kind: "server",
  serverId: "srv-1",
  profileId: "prof-1",
  deviceId: "dev-1",
  baseUrl: "http://127.0.0.1:4820",
  protocolVersion: 1,
}

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "gora-startup-mode-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  registerActiveRuntimeTarget({ kind: "local" }, null)
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("decideStartupMode", () => {
  it("fenced local profile without a server target → connect-screen mode, no local database", () => {
    const mode = decideStartupMode({ kind: "local" }, FENCE)
    expect(mode).toEqual({ kind: "fenced", target: { kind: "local" }, fence: FENCE })
    expect(startupModeHasLocalDatabase(mode)).toBe(false)
  })

  it("fenced profile with a server target → server mode (the fence is informational)", () => {
    const mode = decideStartupMode(SERVER, FENCE)
    expect(mode).toEqual({ kind: "server", target: SERVER, fence: FENCE })
    expect(startupModeHasLocalDatabase(mode)).toBe(false)
    expect(decideStartupMode(SERVER, null)).toEqual({ kind: "server", target: SERVER, fence: null })
  })

  it("not fenced, local target → unchanged local mode with the database", () => {
    const mode = decideStartupMode({ kind: "local" }, null)
    expect(mode).toEqual({ kind: "local", target: { kind: "local" }, fence: null })
    expect(startupModeHasLocalDatabase(mode)).toBe(true)
  })
})

describe("ServerConnection on a fenced local profile", () => {
  it("reports the fence in its status and the fenced startup mode without creating agents.db", () => {
    const profileRoot = tempDir()
    const runtime = createTestRuntime({ profileRoot })
    writeTransferFence(runtime.host.paths.data, FENCE)

    const connection = new ServerConnection({ runtime, log: () => {} })
    expect(connection.getActiveTarget()).toEqual({ kind: "local" })
    expect(connection.getProfileFence()).toEqual(FENCE)
    expect(connection.getStartupMode().kind).toBe("fenced")
    expect(connection.getStatus()).toMatchObject({ kind: "local", status: "local", fence: FENCE, restartRequired: false })
    expect(existsSync(join(runtime.host.paths.data, "agents.db"))).toBe(false)
  })

  it("a stored server target wins over the fence (server mode, fence still reported)", () => {
    const profileRoot = tempDir()
    const runtime = createTestRuntime({ profileRoot })
    writeTransferFence(runtime.host.paths.data, FENCE)
    new RuntimeTargetStore({ dataDir: runtime.host.paths.data, secrets: runtime.secrets }).save(SERVER)

    const connection = new ServerConnection({ runtime, log: () => {} })
    expect(connection.getStartupMode()).toMatchObject({ kind: "server", target: SERVER })
    expect(connection.getStatus()).toMatchObject({ kind: "server", fence: FENCE })
  })

  it("an unfenced local profile is unchanged", () => {
    const runtime = createTestRuntime({ profileRoot: tempDir() })
    const connection = new ServerConnection({ runtime, log: () => {} })
    expect(connection.getStartupMode().kind).toBe("local")
    expect(connection.getStatus().fence).toBeNull()
  })
})

describe("registry gate (S10 mechanism) with a fenced local profile", () => {
  it("refuses local-database operations while the local profile is fenced", () => {
    registerActiveRuntimeTarget({ kind: "local" }, FENCE)
    expect(isServerRuntimeTarget()).toBe(false)
    expect(isProfileFenced()).toBe(true)
    expect(isLocalDatabaseAvailable()).toBe(false)
    expect(getProfileFence()).toEqual(FENCE)
    expect(() => assertLocalRuntimeTarget("The server database")).toThrow(/moved to a server by transfer t-2026-10-16-0001/)
  })

  it("server target: fence is not a local fence; unfenced local: everything allowed", () => {
    registerActiveRuntimeTarget(SERVER, FENCE)
    expect(isProfileFenced()).toBe(false)
    expect(getProfileFence()).toBeNull()
    expect(isLocalDatabaseAvailable()).toBe(false)
    expect(() => assertLocalRuntimeTarget("X")).toThrow(/runs on a server/)

    registerActiveRuntimeTarget({ kind: "local" }, null)
    expect(isProfileFenced()).toBe(false)
    expect(isLocalDatabaseAvailable()).toBe(true)
    expect(() => assertLocalRuntimeTarget("X")).not.toThrow()
  })
})

describe("desktop facade with a fenced local profile", () => {
  const calls: string[] = []
  const localRouter = router({
    projects: router({
      list: publicProcedure.query(() => {
        calls.push("projects.list")
        return [{ id: "would-open-the-database" }]
      }),
      openFolder: publicProcedure.mutation(() => {
        calls.push("projects.openFolder")
        return { canceled: true }
      }),
    }),
    runtimeTarget: router({
      getTarget: publicProcedure.query(() => {
        calls.push("runtimeTarget.getTarget")
        return { kind: "local" }
      }),
    }),
    mystery: router({ thing: publicProcedure.query(() => "unclassified") }),
  })
  const manifest: Record<string, RouteClass> = {
    "projects.list": "server",
    "projects.openFolder": "split",
    "runtimeTarget.getTarget": "desktop-local",
  }
  const ctx = () => createLocalRendererContext({ getWindow: () => null, windowId: 1 })

  it("serves desktop-local procedures and refuses server/split ones with PROFILE_FENCED (no client needed)", async () => {
    const facade = createDesktopFacadeRouter({ localRouter, target: { kind: "local" }, profileFence: FENCE, manifest, log: () => {} })
    expect(facade).not.toBe(localRouter)
    const caller = facade.createCaller(ctx())

    await expect(caller.runtimeTarget.getTarget()).resolves.toEqual({ kind: "local" })

    for (const call of [() => caller.projects.list(), () => caller.projects.openFolder()]) {
      let caught: unknown
      try {
        await call()
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(TRPCError)
      expect((caught as TRPCError).code).toBe("PRECONDITION_FAILED")
      expect((caught as TRPCError).message).toContain("t-2026-10-16-0001")
      expect(procedureErrorDataFromError(caught)?.cause).toBe(FACADE_CAUSE.fenced)
    }
    await expect(caller.mystery.thing()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" })
    expect(calls).toEqual(["runtimeTarget.getTarget"])
  })

  it("without a fence the local router is served untouched", () => {
    expect(createDesktopFacadeRouter({ localRouter, target: { kind: "local" }, profileFence: null, manifest })).toBe(localRouter)
    expect(createDesktopFacadeRouter({ localRouter, target: { kind: "local" }, manifest })).toBe(localRouter)
  })
})
