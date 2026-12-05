/**
 * The device role map covers exactly what the server publishes, and every
 * published procedure goes through the role check before its body runs.
 *
 * A new procedure fails the first test until it is classified in
 * src/shared/device-role-map.ts; until then restricted devices are refused
 * it (the owner keeps it).
 */
import { TRPCError } from "@trpc/server"
import { describe, expect, it } from "vitest"
import { createHeadlessContext, type Context } from "../../main/lib/trpc"
import { DEVICE_PROCEDURE_AREAS } from "../../shared/device-role-map"
import { DEVICE_AREAS, DEVICE_ROLE_FORBIDDEN, type DeviceArea, type DeviceRole } from "../../shared/device-roles"
import { createServerRouter } from "../router"

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking the router by path
const serverRouter = createServerRouter({ registry: { roleOf: () => null } as never, health: () => ({}) as never, events: {} as never }) as any
const published = Object.keys(serverRouter._def.procedures as Record<string, unknown>).sort()

/** What every paired device may call whatever its role. Keep this tiny. */
const CORE = ["debug.getSystemInfo", "i18n.getLocale", "runtime.access.me", "runtime.events", "runtime.whoami", "updates.latest"]

describe("device role map", () => {
  it("classifies every published procedure", () => {
    const missing = published.filter((path) => !Object.hasOwn(DEVICE_PROCEDURE_AREAS, path))
    expect(missing, "classify these in src/shared/device-role-map.ts").toEqual([])
  })

  it("has no entry for a procedure the server does not publish", () => {
    const stale = Object.keys(DEVICE_PROCEDURE_AREAS).filter((path) => !published.includes(path))
    expect(stale).toEqual([])
  })

  it("classifies every mutation as a write", () => {
    const procedures = serverRouter._def.procedures as Record<string, { _def: { type: string } }>
    const readMutations = published.filter((path) => procedures[path]!._def.type === "mutation" && DEVICE_PROCEDURE_AREAS[path]?.access !== "write")
    expect(readMutations).toEqual([])
  })

  it("puts what can run commands on the server behind chats or terminal", () => {
    for (const path of ["worktreeConfig.save", "projects.cloneFromGitHub", "projectOrchestrator.sendToTask", "projectOrchestrator.retryTask", "subagents.runPlan", "runs.start", "subagents.run", "terminal.createOrAttach", "terminal.write"]) {
      const spec = DEVICE_PROCEDURE_AREAS[path]!
      expect(["chats", "terminal"], path).toContain(spec.area)
      expect(spec.access, path).toBe("write")
    }
    expect(DEVICE_PROCEDURE_AREAS["chats.ensureMain"]).toMatchObject({ area: "hub", access: "write" })
  })

  it("keeps core to the start-up essentials", () => {
    const core = Object.entries(DEVICE_PROCEDURE_AREAS).filter(([, spec]) => spec.area === "core").map(([path]) => path).sort()
    expect(core).toEqual(CORE)
  })

  it("files, terminal and devices procedures sit in their areas", () => {
    for (const path of published) {
      const spec = DEVICE_PROCEDURE_AREAS[path]!
      const areas = typeof spec.area === "string" ? [spec.area] : spec.area
      if (path.startsWith("terminal.") && path !== "terminal.listDirectory") expect(areas, path).toEqual(["terminal"])
      if (path.startsWith("files.") && path !== "files.writePastedText") expect(areas, path).toEqual(["files"])
      if (path.startsWith("fileManager.") || path.startsWith("sharedFiles.")) expect(areas, path).toEqual(["files"])
      if (path.startsWith("vaultStore.") || path.startsWith("vaultDisclosure.") || path.startsWith("privateExecution.")) expect(areas, path).toEqual(["vault"])
      if (path.startsWith("macExecutor.")) expect(areas, path).toEqual(["mac"])
      if (path.startsWith("runtime.agentTokens.") || path === "pairing.issue" || path === "runtime.revokeDevice" || path === "runtime.listDevices") {
        expect(areas, path).toEqual(["devices"])
      }
    }
    // Writes that change who may do what are owner-only through the devices area.
    for (const path of ["pairing.issue", "runtime.agentTokens.create", "runtime.revokeDevice", "runtime.access.setRole", "runtime.access.revokeDevice"]) {
      expect(DEVICE_PROCEDURE_AREAS[path]).toMatchObject({ area: "devices", access: "write" })
    }
  })
})

describe("every published procedure goes through the role check", () => {
  const nothing: DeviceRole = {
    preset: "custom",
    permissions: { areas: Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])) as Record<DeviceArea, "none">, fileScope: "projects" },
  }
  const context: Context = {
    ...createHeadlessContext("test"),
    identity: { kind: "device", deviceId: "restricted-device" },
    deviceRole: () => nothing,
  }

  it("refuses a role without areas on every non-core procedure, before input parsing or the body", async () => {
    const caller = serverRouter.createCaller(context)
    const notRefused: string[] = []
    for (const path of published) {
      if (CORE.includes(path)) continue
      const fn = path.split(".").reduce((node: Record<string, unknown>, key) => node?.[key] as Record<string, unknown>, caller) as unknown as (input?: unknown) => Promise<unknown>
      let error: unknown = null
      try {
        const result = await fn(undefined)
        const iterator = (result as { [Symbol.asyncIterator]?: () => AsyncIterator<unknown> })?.[Symbol.asyncIterator]?.()
        if (iterator) await iterator.next()
      } catch (caught) {
        error = caught
      }
      const forbidden =
        error instanceof TRPCError &&
        error.code === "FORBIDDEN" &&
        (error.cause as { procedureErrorData?: { cause?: string } } | undefined)?.procedureErrorData?.cause === DEVICE_ROLE_FORBIDDEN
      if (!forbidden) notRefused.push(path)
    }
    expect(notRefused).toEqual([])
  }, 120_000)
})
