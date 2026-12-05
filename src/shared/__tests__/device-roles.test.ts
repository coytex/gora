import { describe, expect, it } from "vitest"
import {
  DEVICE_AREAS,
  decideDeviceHttpPath,
  decideDeviceProcedure,
  normalizeRole,
  permissionsOf,
  terminalScopeOf,
  type DeviceArea,
  type DeviceRole,
  type ProcedureAccessSpec,
} from "../device-roles"

const owner: DeviceRole = { preset: "owner" }
const projects: DeviceRole = { preset: "projects" }
const viewer: DeviceRole = { preset: "viewer" }
const nothing: DeviceRole = {
  preset: "custom",
  permissions: { areas: Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])) as Record<DeviceArea, "none">, fileScope: "projects" },
}

const read = (area: ProcedureAccessSpec["area"]): ProcedureAccessSpec => ({ area, access: "read" })
const write = (area: ProcedureAccessSpec["area"]): ProcedureAccessSpec => ({ area, access: "write" })
const allowed = (role: DeviceRole, spec: ProcedureAccessSpec | undefined) => decideDeviceProcedure(role, spec).allowed

describe("device role presets", () => {
  it("owner may call everything, classified or not", () => {
    for (const area of DEVICE_AREAS) {
      expect(allowed(owner, read(area))).toBe(true)
      expect(allowed(owner, write(area))).toBe(true)
    }
    expect(allowed(owner, undefined)).toBe(true)
  })

  it("every other role is refused an unclassified procedure", () => {
    for (const role of [projects, viewer, nothing]) {
      expect(decideDeviceProcedure(role, undefined)).toEqual({ allowed: false, reason: "unclassified", area: null })
    }
  })

  it("core is open to every role", () => {
    for (const role of [owner, projects, viewer, nothing]) {
      expect(allowed(role, read("core"))).toBe(true)
      expect(allowed(role, write("core"))).toBe(true)
    }
  })

  it("«Работа с проектами»: chats, projects, terminal, files; no hub, settings, devices, Mac, vault", () => {
    const expected: Record<DeviceArea, boolean> = {
      chats: true, projects: true, terminal: true, files: true,
      hub: false, personal: false, team: false, settings: false, devices: false, mac: false, vault: false,
    }
    for (const area of DEVICE_AREAS) {
      expect(allowed(projects, read(area))).toBe(expected[area])
      expect(allowed(projects, write(area))).toBe(expected[area])
    }
    expect(permissionsOf(projects).fileScope).toBe("files-and-projects")
  })

  it("«Только просмотр»: reads chats, projects, files and the hub; writes nothing; no terminal", () => {
    const reads: Record<DeviceArea, boolean> = {
      chats: true, projects: true, terminal: false, files: true,
      hub: true, personal: true, team: false, settings: false, devices: false, mac: false, vault: false,
    }
    for (const area of DEVICE_AREAS) {
      expect(allowed(viewer, read(area))).toBe(reads[area])
      expect(allowed(viewer, write(area))).toBe(false)
    }
    expect(decideDeviceProcedure(viewer, write("chats"))).toEqual({ allowed: false, reason: "read-only", area: "chats" })
    expect(decideDeviceProcedure(viewer, read("terminal"))).toEqual({ allowed: false, reason: "area", area: "terminal" })
  })

  it("«Свой набор»: per-area switches; devices writes stay owner-only even when switched to full", () => {
    const custom: DeviceRole = {
      preset: "custom",
      permissions: {
        areas: { chats: "read", projects: "none", terminal: "full", files: "read", hub: "full", personal: "none", team: "none", settings: "none", devices: "full", mac: "none", vault: "read" },
        fileScope: "projects",
      },
    }
    expect(allowed(custom, read("chats"))).toBe(true)
    expect(allowed(custom, write("chats"))).toBe(false)
    expect(allowed(custom, read("projects"))).toBe(false)
    expect(allowed(custom, write("terminal"))).toBe(true)
    expect(allowed(custom, write("hub"))).toBe(true)
    expect(allowed(custom, read("vault"))).toBe(true)
    expect(allowed(custom, write("vault"))).toBe(false)
    expect(allowed(custom, read("devices"))).toBe(true)
    expect(decideDeviceProcedure(custom, write("devices"))).toEqual({ allowed: false, reason: "owner-only", area: "devices" })
  })
})

describe("role normalization (stored rows and API input)", () => {
  it("an unknown preset never becomes the owner", () => {
    expect(normalizeRole("admin")).toEqual({ preset: "viewer" })
    expect(normalizeRole(undefined)).toEqual({ preset: "viewer" })
    expect(normalizeRole("OWNER")).toEqual({ preset: "viewer" })
  })

  it("custom permissions with unknown or missing values fall back to the most restrictive ones", () => {
    const role = normalizeRole("custom", { areas: { chats: "full", terminal: "root", files: 1 }, fileScope: "everything" })
    expect(role.preset).toBe("custom")
    const permissions = permissionsOf(role)
    expect(permissions.areas.chats).toBe("full")
    expect(permissions.areas.terminal).toBe("none")
    expect(permissions.areas.files).toBe("none")
    expect(permissions.areas.devices).toBe("none")
    expect(permissions.fileScope).toBe("projects")
    expect(permissionsOf(normalizeRole("custom", "garbage")).areas.chats).toBe("none")
  })

  it("keeps custom projects in full only together with the terminal in full", () => {
    const base = Object.fromEntries(DEVICE_AREAS.map((area) => [area, "none"])) as Record<DeviceArea, "none">
    const withTerminal = (terminal: "none" | "read" | "full") =>
      permissionsOf(normalizeRole("custom", { areas: { ...base, chats: "full", projects: "full", terminal }, fileScope: "projects" }))
    expect(withTerminal("none").areas.projects).toBe("read")
    expect(withTerminal("read").areas.projects).toBe("read")
    expect(withTerminal("full").areas).toMatchObject({ projects: "full", terminal: "full" })
    // The rest is left as sent; the presets are untouched.
    expect(withTerminal("none").areas).toMatchObject({ chats: "full", terminal: "none" })
    expect(permissionsOf(projects).areas.projects).toBe("full")
    // Without the terminal, a write in projects is read-only.
    const noTerminal = normalizeRole("custom", { areas: { ...base, projects: "full" }, fileScope: "projects" })
    expect(decideDeviceProcedure(noTerminal, write("projects"))).toEqual({ allowed: false, reason: "read-only", area: "projects" })
    expect(allowed(noTerminal, read("projects"))).toBe(true)
  })

  it("the terminal's working directory follows the file scope, or projects when files are off", () => {
    expect(terminalScopeOf(permissionsOf(projects))).toBe("files-and-projects")
    expect(terminalScopeOf(permissionsOf(owner))).toBe("server")
    expect(terminalScopeOf({ ...permissionsOf(nothing), fileScope: "server" })).toBe("projects")
  })
})

describe("authenticated non-tRPC paths", () => {
  it("owner reaches every path", () => {
    for (const prefix of ["/assets", "/uploads", "/files", "/models", "/voice", "/executor", "/vault-objects", "/unknown"]) {
      expect(decideDeviceHttpPath(owner, prefix, "POST").allowed).toBe(true)
    }
  })

  it("restricted roles: Mac executor and vault need their areas, files need files, unknown paths are refused", () => {
    expect(decideDeviceHttpPath(projects, "/executor", "GET").allowed).toBe(false)
    expect(decideDeviceHttpPath(projects, "/vault-objects", "GET").allowed).toBe(false)
    expect(decideDeviceHttpPath(projects, "/files", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(projects, "/uploads", "POST").allowed).toBe(true)
    expect(decideDeviceHttpPath(viewer, "/files", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(viewer, "/files", "POST").allowed).toBe(false)
    expect(decideDeviceHttpPath(viewer, "/uploads", "POST").allowed).toBe(false)
    expect(decideDeviceHttpPath(viewer, "/assets", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(nothing, "/assets", "GET").allowed).toBe(false)
    expect(decideDeviceHttpPath(nothing, "/models", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(viewer, "/unknown", "GET")).toEqual({ allowed: false, reason: "unclassified", area: null })
  })

  it("the dev-server preview needs the projects area: pages with read, other methods (and HMR sockets) at full", () => {
    expect(decideDeviceHttpPath(projects, "/preview", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(projects, "/preview", "POST").allowed).toBe(true)
    expect(decideDeviceHttpPath(viewer, "/preview", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(viewer, "/preview", "POST").allowed).toBe(false)
    expect(decideDeviceHttpPath(nothing, "/preview", "GET")).toEqual({ allowed: false, reason: "area", area: "projects" })
  })

  it("/voice: GET reads, every other method needs a write right, clones need settings (A-03: viewer could POST /voice/clones)", () => {
    const hubOnlyWrite: DeviceRole = {
      preset: "custom",
      permissions: { areas: { ...permissionsOf(nothing).areas, hub: "full" }, fileScope: "projects" },
    }
    const settingsFull: DeviceRole = {
      preset: "custom",
      permissions: { areas: { ...permissionsOf(nothing).areas, chats: "full", settings: "full" }, fileScope: "projects" },
    }
    // reads stay open for a viewer
    expect(decideDeviceHttpPath(viewer, "/voice", "GET", "/voice/status").allowed).toBe(true)
    expect(decideDeviceHttpPath(viewer, "/voice", "GET", "/voice/pronunciation/abc").allowed).toBe(true)
    // POST (transcribe, synthesize, clones, clones/check) is a write
    for (const path of ["/voice/transcribe", "/voice/synthesize", "/voice/clones", "/voice/clones/check"]) {
      expect(decideDeviceHttpPath(viewer, "/voice", "POST", path), path).toMatchObject({ allowed: false })
      expect(decideDeviceHttpPath(viewer, "/voice", "POST")).toMatchObject({ allowed: false })
    }
    expect(decideDeviceHttpPath(viewer, "/voice", "DELETE", "/voice/clones/x").allowed).toBe(false)
    expect(decideDeviceHttpPath(viewer, "/voice", "GET", "/voice/clones").allowed).toBe(false)
    // «projects» keeps dictation and read-aloud (chats full) but cannot register a voice (settings, as voice.clones.*)
    expect(decideDeviceHttpPath(projects, "/voice", "POST", "/voice/transcribe").allowed).toBe(true)
    expect(decideDeviceHttpPath(projects, "/voice", "POST", "/voice/synthesize").allowed).toBe(true)
    expect(decideDeviceHttpPath(projects, "/voice", "POST", "/voice/clones")).toEqual({ allowed: false, reason: "area", area: "settings" })
    expect(decideDeviceHttpPath(projects, "/voice", "POST", "/voice/clones/check").allowed).toBe(false)
    expect(decideDeviceHttpPath(projects, "/voice", "POST", "/voice//clones/").allowed).toBe(false)
    expect(decideDeviceHttpPath(projects, "/voice", "POST", "/VOICE/Clones").allowed).toBe(false)
    expect(decideDeviceHttpPath(hubOnlyWrite, "/voice", "POST", "/voice/synthesize").allowed).toBe(true)
    expect(decideDeviceHttpPath(hubOnlyWrite, "/voice", "POST", "/voice/clones").allowed).toBe(false)
    expect(decideDeviceHttpPath(settingsFull, "/voice", "POST", "/voice/clones").allowed).toBe(true)
    expect(decideDeviceHttpPath(owner, "/voice", "POST", "/voice/clones").allowed).toBe(true)
  })

  it("no role below the owner mutates through a read-method-only prefix or without the matching right", () => {
    // /models and /updates are GET/HEAD-only in their handlers (405 otherwise); the owner-less roles may read them.
    expect(decideDeviceHttpPath(viewer, "/models", "GET").allowed).toBe(true)
    expect(decideDeviceHttpPath(viewer, "/updates", "GET").allowed).toBe(true)
    // every other mutating method needs a write right on the prefix's areas
    for (const prefix of ["/assets", "/uploads", "/files", "/vault-objects", "/preview", "/voice", "/executor"]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect(decideDeviceHttpPath(viewer, prefix, method).allowed, `${method} ${prefix}`).toBe(false)
      }
    }
    // an uploads GET is a write too (it hands out upload slots)
    expect(decideDeviceHttpPath(viewer, "/uploads", "GET").allowed).toBe(false)
  })
})

describe("the `personal` and `team` areas", () => {
  it("a role stored before `personal` existed keeps its personal rights through `hub`; `team` is never inherited", () => {
    const stored = normalizeRole("custom", { areas: { chats: "read", hub: "full" }, fileScope: "projects" })
    expect(permissionsOf(stored).areas).toMatchObject({ hub: "full", personal: "full", team: "none" })
    const readOnly = normalizeRole("custom", { areas: { hub: "read" }, fileScope: "projects" })
    expect(permissionsOf(readOnly).areas).toMatchObject({ hub: "read", personal: "read", team: "none" })
    // An explicit `personal` wins over `hub`.
    const explicit = normalizeRole("custom", { areas: { hub: "full", personal: "none" }, fileScope: "projects" })
    expect(permissionsOf(explicit).areas).toMatchObject({ hub: "full", personal: "none" })
  })

  it("the presets: the view-only device still reads the personal sections it read as «hub»; the project preset never did", () => {
    expect(permissionsOf({ preset: "viewer" }).areas).toMatchObject({ hub: "read", personal: "read", team: "none" })
    expect(permissionsOf({ preset: "projects" }).areas).toMatchObject({ hub: "none", personal: "none", team: "none" })
    expect(permissionsOf({ preset: "owner" }).areas).toMatchObject({ personal: "full", team: "full" })
  })

  it("a member role passed as input never carries the server-only `bound` mark", () => {
    const role = normalizeRole("custom", { areas: { chats: "full" }, fileScope: "server", bound: "member" } as never)
    expect((role as { bound?: unknown }).bound).toBeUndefined()
  })
})

