/**
 * The Blender MCP as one of Gora's built-in servers: offered only where the
 * MCP script and the Blender install exist, with the project folder of the run,
 * and gated by the MCP policy (default: every project).
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ policies: { version: 1, servers: {} } as { version: 1; servers: Record<string, unknown> }, fail: false, loads: 0 }))
vi.mock("../../mcp-policy/store", () => ({
  loadMcpPolicyState: async () => {
    state.loads += 1
    if (state.fail) throw new Error("unreadable")
    return { policies: state.policies, credentials: { version: 1, servers: {} } }
  },
}))

import { applyBuiltinMcpPolicy, applyBuiltinMcpPolicyRecord, builtinFingerprint } from "../builtin-policy"
import { BLENDER_SERVER_NAME, getBuiltinMcpServersForAcp, getBuiltinMcpServersRecord, refreshBuiltinMcpServers, resolveBlenderServer } from "../builtin-servers"
import { HUB_EXCLUDED_BUILTINS, POLICY_GATED_BUILTINS } from "../../../../shared/builtin-mcp"

const saved = { ...process.env }
let root: string
let script: string
let binary: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gora-blender-builtin-"))
  mkdirSync(join(root, "home"), { recursive: true })
  script = join(root, "blender-mcp.cjs")
  binary = join(root, "tools", "blender", "current", "blender")
  mkdirSync(join(root, "tools", "blender", "current"), { recursive: true })
  writeFileSync(script, "")
  writeFileSync(binary, "#!/bin/sh\n")
  chmodSync(binary, 0o755)
  process.env.HOME = join(root, "home")
  delete process.env.GORA_BLENDER_BIN
  delete process.env.GORA_BLENDER_TOOLS
  delete process.env.GORA_BLENDER_MCP_SCRIPT
  delete process.env.GORA_PROFILE
  state.policies = { version: 1, servers: {} }
  state.fail = false
  state.loads = 0
  refreshBuiltinMcpServers()
})
afterEach(() => { process.env = { ...saved } })

describe("resolveBlenderServer", () => {
  it("is absent when neither the MCP script nor Blender is there (a Mac, or a server not yet deployed)", () => {
    expect(resolveBlenderServer()).toBeNull()
    process.env.GORA_BLENDER_MCP_SCRIPT = script
    expect(resolveBlenderServer()).toBeNull()
    delete process.env.GORA_BLENDER_MCP_SCRIPT
    process.env.GORA_PROFILE = join(root)
    process.env.GORA_BLENDER_BIN = binary
    expect(resolveBlenderServer()).toBeNull()
  })

  it("finds Blender on the profile volume (tools/blender/current) and runs the script on node", () => {
    process.env.GORA_BLENDER_MCP_SCRIPT = script
    process.env.GORA_PROFILE = root
    const config = resolveBlenderServer({ cwd: "/work/project" })!
    expect(config.command).toBe(process.versions.electron ? "node" : process.execPath)
    expect(config.args).toEqual([script])
    expect(config.env).toMatchObject({ GORA_BLENDER_BIN: binary, GORA_BLENDER_TOOLS: join(root, "tools", "blender"), GORA_BLENDER_PROJECT_DIR: "/work/project" })
    expect(config.env!.PATH).toBeTruthy()
  })

  it("passes the extracted shared libraries when the tools folder has them", () => {
    process.env.GORA_BLENDER_MCP_SCRIPT = script
    process.env.GORA_PROFILE = root
    expect(resolveBlenderServer()!.env).not.toHaveProperty("GORA_BLENDER_LIBS")
    mkdirSync(join(root, "tools", "blender", "libs-bookworm"), { recursive: true })
    expect(resolveBlenderServer()!.env!.GORA_BLENDER_LIBS).toBe(join(root, "tools", "blender", "libs-bookworm"))
  })

  it("honours GORA_BLENDER_BIN without a profile", () => {
    process.env.GORA_BLENDER_MCP_SCRIPT = script
    process.env.GORA_BLENDER_BIN = binary
    expect(resolveBlenderServer()!.env!.GORA_BLENDER_BIN).toBe(binary)
  })
})

describe("built-in server lists", () => {
  it("adds blender to the Claude record and the ACP list, with the run's folder", () => {
    process.env.GORA_BLENDER_MCP_SCRIPT = script
    process.env.GORA_PROFILE = root
    expect(Object.keys(getBuiltinMcpServersRecord("chat-1", { cwd: "/work/p" }))).toContain(BLENDER_SERVER_NAME)
    const acp = getBuiltinMcpServersForAcp("chat-1", { cwd: "/work/p" }).find((server) => server.name === BLENDER_SERVER_NAME)!
    expect(acp.args).toEqual([script])
    expect(acp.env).toContainEqual({ name: "GORA_BLENDER_PROJECT_DIR", value: "/work/p" })
    expect(builtinFingerprint([acp])).toBe(":blender:/work/p")
    expect(builtinFingerprint([{ name: "interix" }])).toBe("")
  })

  it("lists nothing extra where Blender is not installed", () => {
    expect(Object.keys(getBuiltinMcpServersRecord("chat-1", { cwd: "/work/p" }))).not.toContain(BLENDER_SERVER_NAME)
  })

  it("gates exactly the server name the policy knows", () => {
    expect([...POLICY_GATED_BUILTINS].sort()).toEqual([BLENDER_SERVER_NAME, "decisions", "interix", "scrapling"])
    // The main chat still drops Blender and only Blender.
    expect([...HUB_EXCLUDED_BUILTINS]).toEqual([BLENDER_SERVER_NAME])
  })
})

describe("MCP policy for built-ins", () => {
  const blender = { name: "blender", command: "node", args: [], env: [] }
  const other = { name: "other", command: "node", args: [], env: [] }
  const key = "claude::__global__::blender"

  it("is on for every project by default and never touches the store for other servers", async () => {
    expect(await applyBuiltinMcpPolicy([other], "/work/p")).toEqual([other])
    expect(state.loads).toBe(0)
    expect(await applyBuiltinMcpPolicy([other, blender], "/work/p")).toEqual([other, blender])
    expect(await applyBuiltinMcpPolicy([blender], null)).toEqual([blender])
  })

  it("follows a stored scope: selected projects only, none selected means off", async () => {
    state.policies.servers[key] = { scope: "projects", projects: ["/work/a"], auth: "shared" }
    expect(await applyBuiltinMcpPolicy([other, blender], "/work/a")).toEqual([other, blender])
    expect(await applyBuiltinMcpPolicy([other, blender], "/work/b")).toEqual([other])
    expect(await applyBuiltinMcpPolicy([other, blender], null)).toEqual([other])
    state.policies.servers[key] = { scope: "projects", projects: [], auth: "shared" }
    expect(await applyBuiltinMcpPolicy([other, blender], "/work/a")).toEqual([other])
    state.policies.servers[key] = { scope: "global", projects: [], auth: "shared" }
    expect(await applyBuiltinMcpPolicy([other, blender], "/work/zzz")).toEqual([other, blender])
  })

  it("applies to the Claude record form too, and fails closed (leaves Blender out) when the policy cannot be read", async () => {
    state.policies.servers[key] = { scope: "projects", projects: [], auth: "shared" }
    expect(Object.keys(await applyBuiltinMcpPolicyRecord({ other: 1, blender: 2 }, "/work/a"))).toEqual(["other"])
    // An unreadable policy must not override an owner's explicit "off": the gated server is left out, the others stay.
    state.fail = true
    expect(Object.keys(await applyBuiltinMcpPolicyRecord({ other: 1, blender: 2 }, "/work/a"))).toEqual(["other"])
    state.policies = { version: 1, servers: {} }
    expect(Object.keys(await applyBuiltinMcpPolicyRecord({ other: 1, blender: 2 }, "/work/a"))).toEqual(["other"])
    expect(await applyBuiltinMcpPolicy([blender], "/work/a")).toEqual([])
    state.fail = false
    expect(Object.keys(await applyBuiltinMcpPolicyRecord({ other: 1, blender: 2 }, "/work/a"))).toEqual(["other", "blender"])
  })

  it("gates interix, scrapling and decisions the same way (default: everywhere)", async () => {
    const names = ["interix", "scrapling", "decisions"].map((name) => ({ name, command: "node", args: [], env: [] }))
    expect(await applyBuiltinMcpPolicy(names, "/work/p")).toEqual(names)
    state.policies.servers["claude::__global__::interix"] = { scope: "projects", projects: [], auth: "shared" }
    expect((await applyBuiltinMcpPolicy(names, "/work/p")).map((server) => server.name)).toEqual(["scrapling", "decisions"])
  })
})
