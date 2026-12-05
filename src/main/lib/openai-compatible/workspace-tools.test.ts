import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createWorkspaceTools, resolveInside, workspaceAccess, workspaceGuide } from "./workspace-tools"

const run = (tools: Record<string, any>, name: string, input: any) => tools[name].execute(input, { toolCallId: "t", messages: [] })

describe("API agent workspace tools", () => {
  let root: string
  let outside: string
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "gora-ws-"))
    outside = mkdtempSync(join(tmpdir(), "gora-ws-out-"))
    writeFileSync(join(root, "a.txt"), "one\ntwo\nthree\n")
    mkdirSync(join(root, "src", "deep"), { recursive: true })
    writeFileSync(join(root, "src", "deep", "x.ts"), "export {}\n")
    writeFileSync(join(root, "src", "y.json"), "{}")
    writeFileSync(join(outside, "secret.txt"), "secret")
    symlinkSync(outside, join(root, "link"))
  })
  afterAll(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })

  it("gives the tool set the turn allows", () => {
    const base = { cwd: root, mode: "agent" as const, noProject: false, privateProject: false }
    expect(workspaceAccess(base)).toBe("full")
    expect(workspaceAccess({ ...base, mode: "plan" })).toBe("read")
    expect(workspaceAccess({ ...base, privateProject: true })).toBe("files")
    expect(workspaceAccess({ ...base, noProject: true })).toBe("none")
    expect(workspaceAccess({ ...base, cwd: join(root, "missing") })).toBe("none")
    expect(workspaceAccess({ ...base, cwd: "relative" })).toBe("none")
    expect(Object.keys(createWorkspaceTools({ cwd: root, access: "full" })).sort()).toEqual(["Bash", "Edit", "Glob", "Read", "Write"])
    expect(Object.keys(createWorkspaceTools({ cwd: root, access: "files" })).sort()).toEqual(["Edit", "Glob", "Read", "Write"])
    expect(Object.keys(createWorkspaceTools({ cwd: root, access: "read" })).sort()).toEqual(["Glob", "Read"])
    expect(createWorkspaceTools({ cwd: root, access: "none" })).toEqual({})
  })

  it("tells the agent it works in its own folder, and what the server and Mac tools are for", () => {
    const guide = workspaceGuide("full", root)
    expect(guide).toContain(root)
    expect(guide).toMatch(/Bash/)
    expect(guide).toMatch(/curl/)
    expect(guide).toMatch(/do not need a connected Mac or a connected server/)
    expect(guide).toMatch(/`server` only for remote servers/)
    expect(guide).toMatch(/mac_\* tools only for/)
    expect(workspaceGuide("files", root)).toMatch(/no shell/)
    expect(workspaceGuide("read", root)).toMatch(/read-only/)
    expect(workspaceGuide("none", root)).toBe("")
  })

  it("runs commands in the folder, with a download from a local server", async () => {
    const tools = createWorkspaceTools({ cwd: root, access: "full" })
    const pwd = await run(tools, "Bash", { command: "pwd" })
    expect(pwd.exitCode).toBe(0)
    expect(realpathSync(pwd.stdout.trim())).toBe(realpathSync(root))
    const http = await import("node:http")
    const server = http.createServer((_req, res) => { res.end("toolkit-bytes") })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as { port: number }).port
    try {
      const got = await run(tools, "Bash", { command: `curl -fsSL -o toolkit.bin http://127.0.0.1:${port}/x && wc -c < toolkit.bin` })
      expect(got.exitCode).toBe(0)
      expect(readFileSync(join(root, "toolkit.bin"), "utf8")).toBe("toolkit-bytes")
    } finally { server.close() }
    const failing = await run(tools, "Bash", { command: "echo bad >&2; exit 3" })
    expect(failing).toMatchObject({ exitCode: 3, stderr: "bad\n" })
  })

  it("keeps the shell out of the secrets of the backend process", async () => {
    process.env.GORA_TEST_SECRET_TOKEN = "must-not-leak"
    try {
      const out = await run(createWorkspaceTools({ cwd: root, access: "full" }), "Bash", { command: "echo \"[$GORA_TEST_SECRET_TOKEN]\"" })
      expect(out.stdout.trim()).toBe("[]")
    } finally { delete process.env.GORA_TEST_SECRET_TOKEN }
  })

  it("stops a command on timeout and on abort", async () => {
    const tools = createWorkspaceTools({ cwd: root, access: "full" })
    const slow = await run(tools, "Bash", { command: "sleep 30", timeout: 1000 })
    expect(slow.timedOut).toBe(true)
    const controller = new AbortController()
    const pending = tools.Bash.execute({ command: "sleep 30" }, { toolCallId: "t", messages: [], abortSignal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    expect((await pending).interrupted).toBe(true)
  })

  it("reads, writes, edits and finds files inside the folder", async () => {
    const tools = createWorkspaceTools({ cwd: root, access: "full" })
    expect(await run(tools, "Read", { file_path: "a.txt", offset: 2, limit: 1 })).toContain("two")
    await run(tools, "Write", { file_path: "new/dir/f.txt", content: "hello world" })
    expect(readFileSync(join(root, "new/dir/f.txt"), "utf8")).toBe("hello world")
    expect(await run(tools, "Edit", { file_path: "new/dir/f.txt", old_string: "world", new_string: "there" })).toMatchObject({ replacements: 1 })
    expect(readFileSync(join(root, "new/dir/f.txt"), "utf8")).toBe("hello there")
    await expect(run(tools, "Edit", { file_path: "a.txt", old_string: "zzz", new_string: "y" })).rejects.toThrow(/not found/)
    const found = await run(tools, "Glob", { pattern: "**/*.{ts,json}" })
    expect(found.filenames).toEqual(["src/deep/x.ts", "src/y.json"])
    expect((await run(tools, "Glob", { pattern: "*.txt" })).filenames).toContain("a.txt")
  })

  it("refuses paths that leave the folder, symlinks included", async () => {
    const tools = createWorkspaceTools({ cwd: root, access: "full" })
    expect(() => resolveInside(root, "../etc/passwd")).toThrow(/outside/)
    await expect(run(tools, "Read", { file_path: join(outside, "secret.txt") })).rejects.toThrow(/outside/)
    await expect(run(tools, "Read", { file_path: "link/secret.txt" })).rejects.toThrow(/outside/)
    await expect(run(tools, "Write", { file_path: "link/new.txt", content: "x" })).rejects.toThrow(/outside/)
  })

  it("plan mode reads only", () => {
    const tools = createWorkspaceTools({ cwd: root, access: "read" })
    expect(tools.Write).toBeUndefined()
    expect(tools.Bash).toBeUndefined()
  })
})
