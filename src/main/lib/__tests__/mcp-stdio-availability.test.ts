import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkMcpStdioAvailability, getMcpCommandResolutionEnvironment, getMcpUnavailableMessage, getMcpUnavailableStatus, hasMissingMacPath, partitionMcpServers, prepareClaudeMcpOptions } from "../mcp-stdio-availability"

describe("MCP executable availability (filesystem only)", () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "gora-mcp-availability-")) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })
  const available = { available: true }
  function executable(path: string) { writeFileSync(path, "synthetic-not-an-executed-program\n", { mode: 0o700 }); return path }
  function check(command: string, env: Record<string, string> = { PATH: "" }, cwd = root) {
    return checkMcpStdioAvailability({ command }, { cwd, env })
  }

  it("rejects a foreign absolute command without leaking its path or arguments", () => {
    const result = check("/Users/SENTINEL_PRIVATE/bin/node")
    // Off macOS a missing /Users/… command is a path copied from the Mac.
    expect(result).toEqual({ available: false, reason: process.platform === "darwin" ? "command-not-found" : "mac-path-missing" })
    expect(JSON.stringify(result) + getMcpUnavailableMessage(result)).not.toContain("SENTINEL_PRIVATE")
  })
  it("rejects directories, non-executables and dangling executable aliases", () => {
    mkdirSync(join(root, "dir")); writeFileSync(join(root, "plain"), "not executable", { mode: 0o600 })
    symlinkSync(join(root, "missing"), join(root, "alias"))
    expect(check(join(root, "dir"))).toEqual({ available: false, reason: "command-not-executable" })
    expect(check(join(root, "plain"))).toEqual({ available: false, reason: "command-not-executable" })
    expect(check(join(root, "alias"))).toEqual({ available: false, reason: "command-not-found" })
  })
  it("accepts an executable target through an ordinary package-manager symlink", () => {
    symlinkSync(executable(join(root, "real")), join(root, "alias"))
    expect(check(join(root, "alias"))).toEqual(available)
  })
  it("searches only the supplied PATH and respects its order, including a later runnable file", () => {
    const first = join(root, "first"), second = join(root, "second")
    mkdirSync(first); mkdirSync(second)
    writeFileSync(join(first, "tool"), "non-X", { mode: 0o600 }); executable(join(second, "tool"))
    expect(check("tool", { PATH: first })).toEqual({ available: false, reason: "command-not-executable" })
    expect(check("tool", { PATH: `${first}:${second}` })).toEqual(available)
    expect(check("tool", { PATH: join(root, "absent") })).toEqual({ available: false, reason: "command-not-found" })
  })
  it("resolves empty and relative PATH entries against the consumer cwd, not process.cwd", () => {
    const project = join(root, "project"); mkdirSync(project); mkdirSync(join(project, "bin"))
    executable(join(project, "here")); executable(join(project, "bin", "tool"))
    expect(check("here", { PATH: "" }, project)).toEqual(available)
    expect(check("tool", { PATH: "bin" }, project)).toEqual(available)
    expect(check("tool", { PATH: "bin" }, root).available).toBe(false)
  })
  it("never PATH-searches slashed commands or trims a literal executable name", () => {
    mkdirSync(join(root, "bin")); executable(join(root, "bin", "tool")); executable(join(root, " spaced "))
    expect(check("./bin/tool", { PATH: "/absent" })).toEqual(available)
    expect(check("./else/tool", { PATH: join(root, "bin") }).available).toBe(false)
    expect(check(" spaced ")).toEqual(available)
    expect(check("spaced").available).toBe(false)
  })
  it("fails closed for invalid commands and unavailable working directories", () => {
    expect(check("")).toEqual({ available: false, reason: "command-invalid" })
    expect(check("tool\0tail")).toEqual({ available: false, reason: "command-invalid" })
    expect(check(executable(join(root, "tool")), { PATH: "" }, join(root, "absent")))
      .toEqual({ available: false, reason: "working-directory-unavailable" })
  })
  it("uses per-server PATH over consumer PATH, without mutating configuration bytes", () => {
    const bin = join(root, "bin"); mkdirSync(bin); executable(join(bin, "tool"))
    const config = { command: "tool", args: ["/not-an-input-file", "--opaque=SENTINEL"], env: { PATH: bin } }
    const before = JSON.stringify(config)
    expect(checkMcpStdioAvailability(config, { cwd: root, env: { PATH: "/absent" } })).toEqual(available)
    expect(JSON.stringify(config)).toBe(before)
  })
  it("re-evaluates cached baseline candidates after deletion, permission and PATH changes", () => {
    const path = executable(join(root, "tool")); const candidate = { command: "tool" }
    const cached = [candidate]
    const select = (PATH: string) => partitionMcpServers(cached, (s) => s, { cwd: root, env: { PATH } })
    expect(select(root).servers).toEqual(cached)
    chmodSync(path, 0o600); expect(select(root).servers).toEqual([])
    chmodSync(path, 0o700); expect(select(root).servers[0]).toBe(candidate)
    expect(select("/absent").servers).toEqual([])
    expect(select(root).servers[0]).toBe(candidate)
    unlinkSync(path); expect(select(root).servers).toEqual([])
    expect(cached).toEqual([candidate])
  })
  it("preserves HTTP, in-process SDK objects, order and opaque args, and never executes a candidate", () => {
    const marker = join(root, "MUST_NOT_EXIST")
    const program = join(root, "program")
    writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o700 })
    const stdio = { type: "stdio", command: program, args: ["--unknown", "/absent/script"] }
    const http = { type: "http", url: "https://never-contact.invalid/", command: "/absent" }
    const sdk = { type: "sdk", instance: { sentinel: true } }
    const bad = { type: "stdio", command: "/absent" }
    const configs = [http, bad, sdk, stdio]
    const result = partitionMcpServers(configs, s => s.type === "stdio" && "command" in s ? { command: s.command } : undefined,
      { cwd: root, env: { PATH: "" } })
    expect(result.servers).toEqual([http, sdk, stdio])
    expect(result.servers[2]).toBe(stdio)
    expect(result.unavailable.get(bad)).toEqual({ available: false, reason: "command-not-found" })
    expect(() => readFileSync(marker)).toThrow()
  })
  it("uses the same Windows case-insensitive lexical-first env selection for its fingerprint descriptor", () => {
    const a = getMcpCommandResolutionEnvironment({ Path: "A", PathExt: ".EXE" }, "win32")
    const b = getMcpCommandResolutionEnvironment({ Path: "B", PathExt: ".CMD" }, "win32")
    expect(a).toEqual({ platform: "win32", path: "A", pathExt: ".EXE" })
    expect(b).toEqual({ platform: "win32", path: "B", pathExt: ".CMD" })
    expect(a).not.toEqual(b)
    expect(getMcpCommandResolutionEnvironment({ PATH: "first", Path: "ignored", PATHEXT: ".EXE", PathExt: ".CMD" }, "win32"))
      .toEqual({ platform: "win32", path: "first", pathExt: ".EXE" })
  })
})

describe("a path copied from the Mac (/Users/…) on a server", () => {
  const missing = () => false
  it("is recognised in the command and in the args, only off macOS and only when missing", () => {
    expect(hasMissingMacPath({ command: "node", args: ["/Users/me/contour/ops-memory/initin-mcp.mjs"] }, "linux", missing)).toBe(true)
    expect(hasMissingMacPath({ command: "/Users/me/.bun/bin/bun" }, "linux", missing)).toBe(true)
    expect(hasMissingMacPath({ command: "node", args: ["/Users/me/x.mjs"] }, "darwin", missing)).toBe(false)
    expect(hasMissingMacPath({ command: "node", args: ["/Users/me/x.mjs"] }, "linux", () => true)).toBe(false)
    // An imported Mac tree that lives on the server is a server path, not a Mac one.
    expect(hasMissingMacPath({ command: "node", args: ["/srv/import/Users/me/orders/acme-mcp.mjs", "--flag"] }, "linux", missing)).toBe(false)
    expect(hasMissingMacPath({ command: "node", args: [42, null] }, "linux", missing)).toBe(false)
  })

  it.skipIf(process.platform === "darwin")("has its own status and a hint instead of a generic connection error", () => {
    const root = mkdtempSync(join(tmpdir(), "gora-mcp-mac-path-"))
    try {
      const result = checkMcpStdioAvailability({ command: process.execPath, args: ["/Users/SENTINEL_PRIVATE/initin-mcp.mjs"] }, { cwd: root, env: { PATH: "" } })
      expect(result).toEqual({ available: false, reason: "mac-path-missing" })
      expect(getMcpUnavailableStatus(result)).toBe("mac-path-missing")
      expect(getMcpUnavailableStatus({ available: false, reason: "command-not-found" })).toBe("unavailable")
      const message = getMcpUnavailableMessage(result)!
      expect(message).toContain("/Users/…")
      expect(message).not.toContain("SENTINEL_PRIVATE")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.platform === "darwin")("is not launched with a Claude turn", () => {
    const root = mkdtempSync(join(tmpdir(), "gora-mcp-mac-path-"))
    try {
      const { mcpServers } = prepareClaudeMcpOptions({
        "initin-memory": { command: process.execPath, args: ["/Users/SENTINEL_PRIVATE/initin-mcp.mjs"] },
        "acme-memory": { command: process.execPath, args: [join(root, "acme-mcp.mjs")] },
        context7: { type: "http", url: "https://mcp.context7.com/mcp" },
      }, { cwd: root, env: { PATH: "" } })
      expect(Object.keys(mcpServers).sort()).toEqual(["acme-memory", "context7"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
