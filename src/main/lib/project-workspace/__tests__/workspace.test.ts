import { readFileSync, mkdirSync, mkdtempSync, lstatSync, readlinkSync, writeFileSync, existsSync, statSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const store = new Map<string, string>()
vi.mock("../../db/kv", () => ({
  getJson: (key: string) => (store.has(key) ? JSON.parse(store.get(key)!) : null),
  setJson: (key: string, value: unknown) => { store.set(key, JSON.stringify(value)) },
}))
vi.mock("../../../runtime", () => ({ getRuntime: () => ({ host: { paths: { profileRoot: join(tmpdir(), "gora-ws-test-profile") } } }) }))

import { activeApplyHold, getProjectBaseBranch, holdAutoApply, applyHoldReminder, isApplyHeld, releaseAutoApply, setProjectBaseBranch, HOLD_MAX_MINUTES } from "../settings"
import { resolveProjectBaseBranch } from "../base-branch"
import { findNodeModulesFolders, provisionNodeModules } from "../node-modules"
import { ensureTaskArtifactsDir, taskArtifactsPath } from "../artifacts"
import { browserRuntimeVars, clearBrowserRuntimeCache, withBrowserRuntime } from "../../agent-tools/browser-runtime"
import { artifactsBriefSection, renderTaskBrief } from "../../project-orchestrator/brief"

beforeEach(() => { store.clear(); clearBrowserRuntimeCache() })

describe("project workspace settings", () => {
  it("keeps a base branch per project and clears it", () => {
    expect(getProjectBaseBranch("p1")).toBeNull()
    setProjectBaseBranch("p1", " beta ")
    expect(getProjectBaseBranch("p1")).toBe("beta")
    expect(getProjectBaseBranch("p2")).toBeNull()
    setProjectBaseBranch("p1", null)
    expect(getProjectBaseBranch("p1")).toBeNull()
  })

  it("a hold ends by itself, is capped, and release keeps the base branch", () => {
    setProjectBaseBranch("p1", "beta")
    const hold = holdAutoApply("p1", "rollout", 10, 1_000)
    expect(hold.until).toBe(1_000 + 10 * 60_000)
    expect(isApplyHeld("p1", 2_000)).toBe(true)
    expect(isApplyHeld("p2", 2_000)).toBe(false)
    expect(activeApplyHold("p1", hold.until + 1)).toBeNull()
    expect(holdAutoApply("p1", "x", 99_999, 0).until).toBe(HOLD_MAX_MINUTES * 60_000)
    expect(releaseAutoApply("p1", 1)).toBe(true)
    expect(releaseAutoApply("p1", 1)).toBe(false)
    expect(getProjectBaseBranch("p1")).toBe("beta")
  })
})

describe("hold until cleared", () => {
  it("has no expiry, shows a reminder, and release lifts it", () => {
    const hold = holdAutoApply("p1", "night run", null, 1_000)
    expect(hold.indefinite).toBe(true)
    expect(isApplyHeld("p1", 1_000 + 365 * 24 * 3_600_000)).toBe(true)
    expect(applyHoldReminder("p1")).toContain("until cleared")
    expect(applyHoldReminder("p2")).toBe("")
    expect(releaseAutoApply("p1", 1)).toBe(true)
    expect(applyHoldReminder("p1")).toBe("")
  })
  it("a timed hold may last 7 days and is capped there", () => {
    expect(HOLD_MAX_MINUTES).toBe(10080)
    expect(holdAutoApply("p1", "x", 20_000, 0).until).toBe(10080 * 60_000)
    expect(applyHoldReminder("p1", 1)).toContain("until 1970")
  })
})

describe("base branch resolution", () => {
  const branches = new Set(["main", "beta"])
  const run = (head: string | null) => async (_cwd: string, args: string[]) => {
    if (args[0] === "rev-parse") {
      const name = args[args.length - 1].replace("refs/heads/", "")
      if (branches.has(name)) return "sha"
      throw new Error("missing")
    }
    if (args[0] === "symbolic-ref") {
      if (head) return head
      throw new Error("detached")
    }
    throw new Error("unexpected")
  }
  it("prefers the setting, then the checked-out branch, skips unknown names", async () => {
    expect(await resolveProjectBaseBranch("p", "/r", { checkedOut: true }, { run: run("main"), setting: () => "beta" })).toEqual({ branch: "beta", source: "setting" })
    expect(await resolveProjectBaseBranch("p", "/r", { checkedOut: true }, { run: run("beta"), setting: () => null })).toEqual({ branch: "beta", source: "checked-out" })
    expect(await resolveProjectBaseBranch("p", "/r", { checkedOut: true }, { run: run("main"), setting: () => "gone" })).toEqual({ branch: "main", source: "checked-out" })
    expect(await resolveProjectBaseBranch("p", "/r", { checkedOut: true }, { run: run(null), setting: () => null })).toBeNull()
    expect(await resolveProjectBaseBranch("p", "/r", {}, { run: run("beta"), setting: () => null })).toBeNull()
    expect(await resolveProjectBaseBranch("p", "/r", { checkedOut: true }, { run: run("--evil"), setting: () => null })).toBeNull()
  })
})

describe("node_modules for a worktree", () => {
  let root: string
  let wt: string
  beforeEach(() => {
    const base = mkdtempSync(join(tmpdir(), "gora-nm-"))
    root = join(base, "root")
    wt = join(base, "wt")
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true })
    mkdirSync(join(root, "node_modules", ".cache"), { recursive: true })
    writeFileSync(join(root, "node_modules", "pkg", "index.js"), "x")
    mkdirSync(join(root, "packages", "ui", "node_modules", "a"), { recursive: true })
    mkdirSync(join(wt, "packages", "ui"), { recursive: true })
  })
  afterEach(() => { rmSync(join(root, ".."), { recursive: true, force: true }) })

  it("finds the root and workspace folders, not nested node_modules", () => {
    expect(findNodeModulesFolders(root).sort()).toEqual(["node_modules", "packages/ui/node_modules"])
  })

  it("copies the folder (a real directory, not a link) and drops caches", async () => {
    const result = await provisionNodeModules(wt, root)
    const nm = join(wt, "node_modules")
    expect(result.folders.map((f) => f.path).sort()).toEqual(["node_modules", "packages/ui/node_modules"])
    if (process.platform === "linux" || process.platform === "darwin") {
      expect(lstatSync(nm).isSymbolicLink()).toBe(false)
      expect(existsSync(join(nm, "pkg", "index.js"))).toBe(true)
      expect(existsSync(join(nm, ".cache"))).toBe(false)
      expect(existsSync(join(root, "node_modules", ".cache"))).toBe(true)
      expect(existsSync(join(wt, "packages", "ui", "node_modules", "a"))).toBe(true)
    }
  })

  it("falls back to the symlink when the copy fails, and leaves an existing folder alone", async () => {
    const result = await provisionNodeModules(wt, root, { copy: async () => { throw new Error("EXDEV") }, find: () => ["node_modules"] })
    expect(result.folders).toEqual([{ path: "node_modules", mode: "symlink" }])
    expect(readlinkSync(join(wt, "node_modules"))).toBe(join(root, "node_modules"))
    // a second run replaces the link with the copy
    const again = await provisionNodeModules(wt, root, { copy: async (s, t) => { mkdirSync(t, { recursive: true }); return "hardlink" }, find: () => ["node_modules"] })
    expect(again.folders).toEqual([{ path: "node_modules", mode: "hardlink" }])
    expect(lstatSync(join(wt, "node_modules")).isSymbolicLink()).toBe(false)
    const third = await provisionNodeModules(wt, root, { find: () => ["node_modules"] })
    expect(third.folders).toEqual([{ path: "node_modules", mode: "present" }])
    expect(statSync(join(wt, "node_modules")).isDirectory()).toBe(true)
  })

  it("an in-place write to a generated client in the worktree leaves the root untouched; no staging folder is left", async () => {
    mkdirSync(join(root, "node_modules", ".prisma", "client"), { recursive: true })
    writeFileSync(join(root, "node_modules", ".prisma", "client", "index.js"), "root-client")
    await provisionNodeModules(wt, root, { find: () => ["node_modules"] })
    writeFileSync(join(wt, "node_modules", ".prisma", "client", "index.js"), "task-client")
    expect(readFileSync(join(root, "node_modules", ".prisma", "client", "index.js"), "utf8")).toBe("root-client")
    expect(existsSync(join(wt, "node_modules.gora-tmp"))).toBe(false)
  })

  it("a failed copy leaves no half-made folder behind", async () => {
    await provisionNodeModules(wt, root, { copy: async (_s, t) => { mkdirSync(t, { recursive: true }); throw new Error("timeout") }, find: () => ["node_modules"] })
    expect(existsSync(join(wt, "node_modules.gora-tmp"))).toBe(false)
    expect(lstatSync(join(wt, "node_modules")).isSymbolicLink()).toBe(true)
  })

  it("does nothing for the project root itself", async () => {
    expect((await provisionNodeModules(root, root)).folders).toEqual([])
  })
})

describe("task artifacts and brief", () => {
  it("makes a stable folder outside any worktree and names it in the brief", () => {
    const dir = ensureTaskArtifactsDir("proj/1", "task-abc", join(tmpdir(), "gora-ws-test-profile"))
    expect(dir).toBe(taskArtifactsPath("proj/1", "task-abc", join(tmpdir(), "gora-ws-test-profile")))
    expect(dir!.includes("proj_1")).toBe(true)
    expect(existsSync(dir!)).toBe(true)
    const text = renderTaskBrief("T", { objective: "o", inputFiles: [], constraints: [], successCriteria: [] }, [], dir)
    expect(text).toContain(artifactsBriefSection(dir!))
    expect(text.indexOf("## Evidence")).toBeLessThan(text.indexOf("## Delivery"))
    expect(renderTaskBrief("T", { objective: "o", inputFiles: [], constraints: [], successCriteria: [] }, [])).not.toContain("## Evidence")
  })
})

describe("browser runtime env", () => {
  const install = { executable: "/b/chrome-headless-shell", headlessShell: true, libraryPaths: ["/libs"] }
  it("sets the browser path and library path, never overriding what is set", () => {
    expect(browserRuntimeVars({}, () => install)).toEqual({ PLAYWRIGHT_CHROMIUM_EXECUTABLE: "/b/chrome-headless-shell", LD_LIBRARY_PATH: "/libs", GORA_CHROMIUM_LIBS: "/libs" })
    clearBrowserRuntimeCache()
    expect(browserRuntimeVars({ PLAYWRIGHT_CHROMIUM_EXECUTABLE: "/mine", LD_LIBRARY_PATH: "/x", GORA_CHROMIUM_LIBS: "/libs" }, () => install)).toEqual({ LD_LIBRARY_PATH: "/x:/libs" })
    clearBrowserRuntimeCache()
    expect(browserRuntimeVars({ LD_LIBRARY_PATH: "/libs", PLAYWRIGHT_CHROMIUM_EXECUTABLE: "/m", GORA_CHROMIUM_LIBS: "/libs" }, () => install)).toEqual({})
  })
  it("is empty without a browser and only applies on linux", () => {
    expect(browserRuntimeVars({}, () => null)).toEqual({})
    const env = { A: "1" }
    expect(withBrowserRuntime(env, "darwin")).toBe(env)
  })
})
