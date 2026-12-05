import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.setConfig({ testTimeout: 30_000 })
import { PREVIEW_RUNNER_PORT_MAX, PREVIEW_RUNNER_PORT_MIN, type PreviewRunnerPhase, type PreviewRunnerStatus } from "../../../../shared/preview-runner"
import type { PreviewAgent } from "../agent-engines"
import { PREVIEW_AGENT_TOOLS } from "../agent-tools"
import { PreviewRunner, type PreviewRunnerDeps } from "../runner"
import { memoryTrustStore } from "../trust-store"
import { configurePreviewRunner, disposePreviewRunner, getPreviewRunner, resetPreviewRunnerForTests } from "../index"

const ID = "p1"
let root = ""
const runners: PreviewRunner[] = []

/** A dev server that answers on $PORT and leaves a child of its own behind, in its process group. */
const SERVER_JS = `
const http = require("http")
const { spawn } = require("child_process")
const child = spawn("sleep", ["300"], { stdio: "ignore" })
require("fs").writeFileSync("child.pid", String(child.pid))
http.createServer((req, res) => res.end("hello from the dev server")).listen(Number(process.env.PORT), "127.0.0.1", () => console.log("listening on " + process.env.PORT))
`

function makeRunner(overrides: Partial<PreviewRunnerDeps> = {}, folder = root): PreviewRunner {
  const runner = new PreviewRunner({
    resolveProject: (id) => (id === ID || id === "p2" ? { path: folder, name: "Throwaway" } : null),
    baseEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/local/bin" }),
    readyTimeoutMs: 15_000,
    stopGraceMs: 1500,
    ...overrides,
  })
  runners.push(runner)
  return runner
}

async function until(runner: PreviewRunner, phases: PreviewRunnerPhase[], timeoutMs = 20_000, id = ID): Promise<PreviewRunnerStatus> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const status = await runner.status(id)
    if (phases.includes(status.phase)) return status
    if (Date.now() > deadline) throw new Error(`still ${status.phase} (${JSON.stringify(status.steps)}): ${status.logTail.join(" | ")}`)
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
}

function get(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path: "/" }, (res) => {
      let body = ""
      res.on("data", (chunk) => (body += chunk))
      res.on("end", () => resolve(body))
    })
      .on("error", reject)
      .end()
  })
}

/** Running (a zombie nobody reaped in the container is gone). */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z"
  } catch {
    return true
  }
}

function writeProject(files: Record<string, string>, folder = root) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(folder, path, ".."), { recursive: true })
    writeFileSync(join(folder, path), content)
  }
}

const recipeFile = (extra: Record<string, unknown> = {}) => ({ ".gora/preview.json": JSON.stringify({ version: 1, label: "Test app", command: ["node", "server.js"], env: ["PORT", "HOST"], ...extra }) })

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "gora-runner-")))
})
afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.dispose()))
  rmSync(root, { recursive: true, force: true })
})

describe("process lifecycle", () => {
  it("start: detect, allocate a port of the range, start, wait for HTTP, running", async () => {
    writeProject({ "server.js": SERVER_JS, ...recipeFile() })
    const runner = makeRunner()
    const first = await runner.start(ID)
    expect(["detecting", "installing", "starting", "waiting"]).toContain(first.phase)
    const status = await until(runner, ["running", "failed"])
    expect(status.phase).toBe("running")
    expect(status.port).toBeGreaterThanOrEqual(PREVIEW_RUNNER_PORT_MIN)
    expect(status.port).toBeLessThanOrEqual(PREVIEW_RUNNER_PORT_MAX)
    expect(status.previewPath).toBe(`/preview/${status.port}/`)
    expect(status.url).toBe(`http://localhost:${status.port}/`)
    expect(status.source).toBe("recipe")
    expect(status.steps.map((step) => step.code)).toEqual(["detect", "start", "wait"])
    expect(status.steps.every((step) => step.state === "done")).toBe(true)
    expect(await get(status.port!)).toBe("hello from the dev server")
    expect(status.logTail.join("\n")).toContain(`listening on ${status.port}`)
    // the log is kept in the project, and the state while it runs
    expect(readFileSync(join(root, ".gora", "preview.log"), "utf8")).toContain("listening on")
    expect(JSON.parse(readFileSync(join(root, ".gora", "preview-state.json"), "utf8")).port).toBe(status.port)
    expect(runner.rootPids().size).toBe(1)
  })

  it("stop kills the whole process group, not only the leader", async () => {
    writeProject({ "server.js": SERVER_JS, ...recipeFile() })
    const runner = makeRunner()
    await runner.start(ID)
    const running = await until(runner, ["running"])
    const childPid = Number(readFileSync(join(root, "child.pid"), "utf8"))
    expect(alive(childPid)).toBe(true)
    const stopped = await runner.stop(ID)
    expect(stopped.phase).toBe("stopped")
    expect(stopped.port).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(alive(childPid)).toBe(false)
    await expect(get(running.port!)).rejects.toBeTruthy()
    expect(existsSync(join(root, ".gora", "preview-state.json"))).toBe(false)
    expect(runner.rootPids().size).toBe(0)
  })

  it("a start while it runs changes nothing; restart replaces it with a new process", async () => {
    writeProject({ "server.js": SERVER_JS, ...recipeFile() })
    const runner = makeRunner()
    await runner.start(ID)
    const first = await until(runner, ["running"])
    expect((await runner.start(ID)).phase).toBe("running")
    const firstChild = Number(readFileSync(join(root, "child.pid"), "utf8"))
    await runner.restart(ID)
    const second = await until(runner, ["running"])
    expect(second.readyAt).not.toBe(first.readyAt)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(alive(firstChild)).toBe(false)
    expect(await get(second.port!)).toBe("hello from the dev server")
    expect(runner.rootPids().size).toBe(1)
  })

  it("a crash during the start is a failure with the log tail", async () => {
    writeProject({ "server.js": 'console.log("about to fail"); console.error("Error: cannot find module x"); process.exit(3)', ...recipeFile() })
    const runner = makeRunner()
    await runner.start(ID)
    const status = await until(runner, ["failed", "running"])
    expect(status.phase).toBe("failed")
    expect(status.failure).toEqual({ code: "crashed", message: "exit 3" })
    expect(status.logTail).toEqual(expect.arrayContaining(["about to fail", "Error: cannot find module x"]))
    expect(status.steps.some((step) => step.state === "failed")).toBe(true)
    expect(status.aiAvailable).toBe(true)
    expect(runner.rootPids().size).toBe(0)
  })

  it("an app that never answers: not-ready, and what it left running is stopped", async () => {
    writeProject({ "server.js": 'require("fs").writeFileSync("pid", String(process.pid)); setInterval(() => {}, 1000)', ...recipeFile() })
    const runner = makeRunner({ readyTimeoutMs: 900 })
    await runner.start(ID)
    const status = await until(runner, ["failed", "running"])
    expect(status.failure?.code).toBe("not-ready")
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(alive(Number(readFileSync(join(root, "pid"), "utf8")))).toBe(false)
  })

  it("a command that does not exist fails plainly", async () => {
    writeProject(recipeFile({ command: ["./nothing-here"] }))
    const runner = makeRunner()
    await runner.start(ID)
    const status = await until(runner, ["failed", "running"])
    expect(status.failure?.code).toBe("crashed")
    expect(status.failure?.message).toMatch(/not found/)
  })

  it("an unsafe saved recipe is never run (bad-recipe is reported when nothing else applies)", async () => {
    writeProject({ ".gora/preview.json": JSON.stringify({ version: 1, command: ["bash", "-c", "touch pwned"] }) })
    const runner = makeRunner({ agent: async () => null })
    await runner.start(ID)
    const status = await until(runner, ["nothing", "failed"])
    expect(status.phase).toBe("nothing")
    expect(existsSync(join(root, "pwned"))).toBe(false)
  })

  it("install steps run when the install folder is missing and are skipped when it is there", async () => {
    writeProject({ "server.js": SERVER_JS, "package.json": '{"name":"t","version":"1.0.0"}', ...recipeFile({ install: [{ command: ["npm", "install", "--no-audit", "--no-fund", "--offline"] }], installUnless: "node_modules" }) })
    const runner = makeRunner()
    await runner.start(ID)
    const status = await until(runner, ["running", "failed"], 60_000)
    expect(status.phase).toBe("running")
    expect(status.steps.map((step) => step.code)).toContain("install")
    expect(status.steps.find((step) => step.code === "install")?.params).toEqual({ manager: "npm" })
    expect(status.logTail.join("\n")).toContain("$ npm install")
    await runner.stop(ID)
    mkdirSync(join(root, "node_modules"))
    await runner.start(ID)
    const again = await until(runner, ["running", "failed"])
    expect(again.steps.map((step) => step.code)).not.toContain("install")
  }, 90_000)

  it("a failing install step is install-failed and nothing is started", async () => {
    writeProject({ "server.js": SERVER_JS, "package.json": '{"name":"t","version":"1.0.0","dependencies":{"nope-not-cached":"1.0.0"}}', ...recipeFile({ install: [{ command: ["npm", "install", "--no-audit", "--no-fund", "--offline"] }], installUnless: "node_modules" }) })
    const runner = makeRunner()
    await runner.start(ID)
    const status = await until(runner, ["running", "failed"], 60_000)
    expect(status.failure?.code).toBe("install-failed")
    expect(existsSync(join(root, "child.pid"))).toBe(false)
  }, 90_000)

  it("stopping during an install ends it", async () => {
    writeProject({ "server.js": SERVER_JS, "package.json": '{"name":"t","version":"1.0.0"}', ...recipeFile({ install: [{ command: ["npm", "install", "--no-audit", "--no-fund"] }], installUnless: "node_modules" }) })
    const runner = makeRunner()
    await runner.start(ID)
    await until(runner, ["installing", "running", "failed"])
    const stopped = await runner.stop(ID)
    expect(stopped.phase).toBe("stopped")
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect((await runner.status(ID)).phase).toBe("stopped")
    expect(existsSync(join(root, "child.pid"))).toBe(false)
  }, 60_000)
})

describe("idle, restarts, projects", () => {
  it("a preview nobody uses is stopped after the idle limit; use (a proxied request, a viewing status) keeps it", async () => {
    writeProject({ "server.js": SERVER_JS, ...recipeFile() })
    let now = 1_000_000
    const runner = makeRunner({ now: () => now, idleMs: 3 * 3_600_000 })
    await runner.start(ID)
    const status = await until(runner, ["running"])
    now += 2 * 3_600_000
    expect(await runner.stopIdle()).toEqual([])
    runner.touchPort(status.port!)
    now += 2 * 3_600_000
    expect(await runner.stopIdle()).toEqual([])
    await runner.status(ID, { viewing: true })
    now += 2 * 3_600_000
    expect(await runner.stopIdle()).toEqual([])
    now += 2 * 3_600_000
    expect(await runner.stopIdle()).toEqual([ID])
    const after = await runner.status(ID)
    expect(after.phase).toBe("stopped")
    expect(after.stoppedReason).toBe("idle")
    await expect(get(status.port!)).rejects.toBeTruthy()
  })

  it("after a server restart the preview reads as stopped (the processes are gone); nothing is started or killed", async () => {
    writeProject({ ".gora/preview-state.json": JSON.stringify({ port: 5311, pid: process.pid, startedAt: 12345 }) })
    const runner = makeRunner()
    const status = await runner.status(ID)
    expect(status.phase).toBe("stopped")
    expect(status.stoppedReason).toBe("restart")
    expect(status.aiAvailable).toBe(true)
    expect(existsSync(join(root, ".gora", "preview-state.json"))).toBe(false)
    expect(alive(process.pid)).toBe(true)
    expect(runner.rootPids().size).toBe(0)
    expect((await runner.status(ID)).stoppedReason).toBe("restart")
  })

  it("a deleted project's preview is stopped; other projects' previews are untouched", async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), "gora-runner-other-")))
    try {
      writeProject({ "server.js": SERVER_JS, ...recipeFile() })
      writeProject({ "server.js": SERVER_JS, ...recipeFile() }, other)
      const runner = new PreviewRunner({
        resolveProject: (id) => (id === ID ? { path: root, name: "a" } : id === "p2" ? { path: other, name: "b" } : null),
        baseEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
        stopGraceMs: 1500,
      })
      runners.push(runner)
      await runner.start(ID)
      await runner.start("p2")
      const one = await until(runner, ["running"], 20_000, ID)
      const two = await until(runner, ["running"], 20_000, "p2")
      expect(one.port).not.toBe(two.port)
      await runner.stopProjects([ID, "no-such-project"])
      expect((await runner.status(ID)).phase).toBe("stopped")
      expect((await runner.status("p2")).phase).toBe("running")
      expect(await get(two.port!)).toBe("hello from the dev server")
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  it("an unknown project is an error, not an entry", async () => {
    await expect(makeRunner().start("nope")).rejects.toThrow(/not found/)
  })
})

describe("the run guide steers a plain start", () => {
  // A front-only guess: the stack rules find `npm start` and would run just this.
  const GUESS = { "package.json": '{"name":"t","version":"1.0.0","scripts":{"start":"node server.js"}}', "server.js": SERVER_JS }
  const LAUNCHER = 'import { spawn } from "node:child_process"\nspawn("node", ["server.js"], { stdio: "inherit", env: process.env })\n'

  it("runs the helper first when .gora/RUN.md exists, and saves what the helper started", async () => {
    writeProject({ ...GUESS, ".gora/RUN.md": "# Run\nThe app needs the api and the web part: use .gora/preview.mjs." })
    const seen: { prompt?: string; system?: string } = {}
    const agent: PreviewAgent = async ({ tools, prompt, system }) => {
      seen.prompt = prompt
      seen.system = system
      expect(await tools.call("write_file", { path: "preview.mjs", content: LAUNCHER.replace("spawn(", "// a launcher\nspawn(") })).toMatch(/^written/)
      const started = await tools.call("preview", { action: "start", command: ["node", ".gora/preview.mjs", "{port}", "{host}"], env: ["PORT", "HOST"], label: "api + web" })
      expect(started).toContain("running")
      expect(await tools.call("write_file", { path: "RUN.md", content: "# Run\nStarted through .gora/preview.mjs (api and web)." })).toMatch(/^written/)
      return "Started."
    }
    const runner = makeRunner({ agent: async () => agent })
    await runner.start(ID, { trust: true })
    const status = await until(runner, ["running", "failed", "nothing"], 30_000)
    expect(status.phase).toBe("running")
    expect(status.source).toBe("ai")
    expect(seen.prompt).toContain("<run-guide>")
    expect(seen.prompt).toContain("api and the web part")
    expect(JSON.parse(readFileSync(join(root, ".gora", "preview.json"), "utf8")).command).toEqual(["node", ".gora/preview.mjs", "{port}", "{host}"])
    expect(readFileSync(join(root, ".gora", "RUN.md"), "utf8")).toContain("api and web")
    expect(existsSync(join(root, ".gora", "preview.mjs"))).toBe(true)
  })

  it("falls back to the stack guess when the helper does not get it running", async () => {
    writeProject({ ...GUESS, ".gora/RUN.md": "# Run\nstart with npm start" })
    const runner = makeRunner({ agent: async () => async () => "I could not start it." })
    await runner.start(ID, { trust: true })
    const status = await until(runner, ["running", "failed", "nothing"], 30_000)
    expect(status.phase).toBe("running")
    expect(status.source).toBe("stack")
    expect(status.aiTried).toBe(true)
  })

  it("falls back to the stack guess when no helper is available", async () => {
    writeProject({ ...GUESS, ".gora/RUN.md": "# Run\nstart with npm start" })
    const runner = makeRunner({ agent: async () => null })
    await runner.start(ID, { trust: true })
    const status = await until(runner, ["running", "failed", "nothing"], 30_000)
    expect(status.phase).toBe("running")
    expect(status.source).toBe("stack")
  })

  it("calls the helper once for a guess without a guide (it writes the guide), then falls back to the guess", async () => {
    writeProject(GUESS)
    let called = 0
    const runner = makeRunner({ agent: async () => async () => ((called += 1), "x") })
    await runner.start(ID, { trust: true })
    const status = await until(runner, ["running", "failed", "nothing"], 30_000)
    expect(status.source).toBe("stack")
    expect(called).toBe(1)
  })

  it("keeps a saved recipe authoritative: no helper run, the guide is for the helper and the agents", async () => {
    writeProject({ "server.js": SERVER_JS, ".gora/RUN.md": "# Run", ...recipeFile() })
    let called = 0
    const runner = makeRunner({ agent: async () => async () => ((called += 1), "x") })
    await runner.start(ID, { trust: true })
    const status = await until(runner, ["running", "failed", "nothing"], 30_000)
    expect(status.source).toBe("recipe")
    expect(called).toBe(0)
  })
})

describe("the AI helper", () => {
  const UNKNOWN_APP = { "README.md": "run it with: node server.js (set PORT)", "server.js": SERVER_JS, "notes.txt": "x", ".env": "SECRET_TOKEN=hunter2" }

  it("gets the preview tool and read access only, starts the app and saves the recipe", async () => {
    writeProject(UNKNOWN_APP)
    const seen: Record<string, string> = {}
    const agent: PreviewAgent = async ({ tools, prompt, system }) => {
      expect(tools.definitions.map((definition) => definition.name).sort()).toEqual(["list_files", "preview", "read_file", "search_files", "write_file"])
      expect(tools.definitions.map((definition) => definition.name)).toEqual(PREVIEW_AGENT_TOOLS.map((definition) => definition.name))
      expect(system).toMatch(/\.gora\/RUN\.md/)
      expect(system).toMatch(/cannot edit product code/)
      expect(prompt).toContain("Throwaway")
      seen.list = await tools.call("list_files", {})
      seen.readme = await tools.call("read_file", { path: "README.md" })
      seen.search = await tools.call("search_files", { text: "PORT" })
      // not reachable: secrets, outside the project, writing, anything but the four tools
      seen.env = await tools.call("read_file", { path: ".env" })
      seen.up = await tools.call("read_file", { path: "../../etc/passwd" })
      seen.abs = await tools.call("read_file", { path: "/etc/passwd" })
      seen.write = await tools.call("write_file", { path: "server.js", content: "y" })
      seen.bash = await tools.call("bash", { command: "id" })
      // a shell through the preview tool is refused by the same checks as every start
      seen.shell = await tools.call("preview", { action: "start", command: ["bash", "-c", "touch pwned"] })
      seen.cwd = await tools.call("preview", { action: "start", command: ["node", "server.js"], cwd: "../.." })
      seen.port = await tools.call("preview", { action: "start", command: ["node", "server.js", "--port", "80"], env: ["PORT"], label: "x" }).then((text) => text)
      seen.started = await tools.call("preview", { action: "start", command: ["node", "server.js"], env: ["PORT", "HOST"], label: "Node app" })
      seen.status = await tools.call("preview", { action: "status" })
      seen.logs = await tools.call("preview", { action: "logs", lines: 5 })
      return "Started the node app."
    }
    const runner = makeRunner({ agent: async () => agent })
    await runner.start(ID)
    await until(runner, ["running", "failed", "nothing"], 30_000)
    let status = await runner.status(ID)
    for (let i = 0; i < 100 && status.aiRunning; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      status = await runner.status(ID)
    }
    expect(status.phase).toBe("running")
    expect(status.source).toBe("ai")
    expect(status.aiTried).toBe(true)
    expect(status.aiRunning).toBe(false)
    expect(status.steps.map((step) => step.code)).toEqual(expect.arrayContaining(["ai-look", "ai-run"]))
    expect(await get(status.port!)).toBe("hello from the dev server")
    expect(seen.list).toContain("server.js")
    expect(seen.list).not.toContain(".env")
    expect(seen.readme).toContain("node server.js")
    expect(seen.search).toContain("README.md:1:")
    for (const key of ["env", "up", "abs"]) expect(seen[key]).toMatch(/^error:/)
    expect(seen.env).not.toContain("hunter2")
    expect(seen.write).toMatch(/^error:/)
    expect(readFileSync(join(root, "server.js"), "utf8")).toBe(SERVER_JS)
    expect(seen.bash).toMatch(/unknown tool/)
    expect(JSON.parse(seen.shell)).toMatchObject({ status: "failed", reason: "bad-recipe" })
    expect(JSON.parse(seen.cwd)).toMatchObject({ status: "failed", reason: "bad-recipe" })
    expect(JSON.parse(seen.started)).toMatchObject({ status: "running", saved: true })
    expect(existsSync(join(root, "pwned"))).toBe(false)
    // the proven recipe is saved: no port in the argv, names only in env, the port it ran on remembered
    const saved = JSON.parse(readFileSync(join(root, ".gora", "preview.json"), "utf8"))
    expect(saved).toMatchObject({ version: 1, label: "Node app", command: ["node", "server.js"], env: ["PORT", "HOST"], port: status.port })
    // the next start needs no AI
    await runner.stop(ID)
    const quiet = makeRunner({
      agent: async () => {
        throw new Error("the AI must not be asked again")
      },
    })
    await quiet.start(ID)
    const again = await until(quiet, ["running", "failed", "nothing"], 30_000)
    expect(again.phase).toBe("running")
    expect(again.source).toBe("recipe")
    expect(again.aiTried).toBe(false)
  }, 60_000)

  it("a failed start goes back to the helper with the log, and it fixes the recipe", async () => {
    writeProject({ "server.js": SERVER_JS, ...recipeFile({ command: ["node", "server.js", "--broken"], env: [] }) })
    const prompts: string[] = []
    const agent: PreviewAgent = async ({ tools, prompt }) => {
      prompts.push(prompt)
      const fixed = JSON.parse(await tools.call("preview", { action: "start", command: ["node", "server.js"], env: ["PORT"] }))
      return fixed.status === "running" ? "fixed" : "could not"
    }
    const runner = makeRunner({ agent: async () => agent, readyTimeoutMs: 1500 })
    await runner.start(ID)
    const failed = await until(runner, ["failed"])
    expect(failed.aiAvailable).toBe(true)
    await runner.askAi(ID)
    expect((await runner.status(ID)).aiRunning).toBe(true)
    const status = await until(runner, ["running", "failed"], 30_000)
    expect(status.phase).toBe("running")
    expect(prompts[0]).toContain("The automatic start failed")
    expect(prompts[0]).toContain("Throwaway")
    expect(JSON.parse(readFileSync(join(root, ".gora", "preview.json"), "utf8")).env).toEqual(["PORT"])
  }, 60_000)

  it("«nothing to preview» from the helper is a plain explanation, not a failure", async () => {
    writeProject({ "notes.txt": "x", "main.rs": "fn main() {}" })
    const agent: PreviewAgent = async () => "I looked.\nNOTHING_TO_PREVIEW: it is a command line tool that prints a report"
    const runner = makeRunner({ agent: async () => agent })
    await runner.start(ID)
    const status = await until(runner, ["nothing", "failed", "running"])
    expect(status.phase).toBe("nothing")
    expect(status.nothing).toEqual({ reason: "unknown", message: "it is a command line tool that prints a report" })
    expect(status.failure).toBeNull()
  })

  it("no engine: the unknown app says so; a library is explained and the helper only runs when asked", async () => {
    writeProject({ "notes.txt": "x", "main.rs": "fn main() {}" })
    const unavailable = makeRunner({ agent: async () => null })
    await unavailable.start(ID)
    const status = await until(unavailable, ["nothing", "failed"])
    expect(status).toMatchObject({ phase: "nothing", nothing: { reason: "unknown" } })
    await unavailable.askAi(ID)
    const asked = await until(unavailable, ["failed", "nothing", "running"])
    expect(asked.failure?.code).toBe("ai-unavailable")

    const lib = realpathSync(mkdtempSync(join(tmpdir(), "gora-runner-lib-")))
    try {
      writeProject({ "package.json": '{"name":"lib","main":"index.js"}', "index.js": "" }, lib)
      let asks = 0
      const runner = makeRunner({ agent: async () => async () => (asks++, "NOTHING_TO_PREVIEW: nothing to run") }, lib)
      await runner.start(ID)
      const library = await until(runner, ["nothing", "failed"])
      expect(library.nothing?.reason).toBe("library")
      expect(asks).toBe(0)
      await runner.askAi(ID)
      await until(runner, ["nothing", "failed"])
      expect(asks).toBe(1)
    } finally {
      rmSync(lib, { recursive: true, force: true })
    }
  })

  it("a helper that gives up is ai-failed with its words; a stop cancels it", async () => {
    writeProject({ "notes.txt": "x", "main.rs": "fn main() {}" })
    const runner = makeRunner({ agent: async () => async () => "I could not work out how this starts." })
    await runner.start(ID)
    const failed = await until(runner, ["failed", "nothing"])
    expect(failed.failure).toEqual({ code: "ai-failed", message: "I could not work out how this starts." })

    let aborted = false
    const slow = makeRunner({
      agent: async () => ({ signal }) =>
        new Promise<string>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true
            reject(new Error("aborted"))
          })
        }),
    })
    await slow.start(ID)
    expect((await until(slow, ["asking-ai"])).aiRunning).toBe(true)
    expect((await slow.stop(ID)).phase).toBe("stopped")
    expect(aborted).toBe(true)
    expect((await slow.status(ID)).aiRunning).toBe(false)
  })
})

/** A dev server that records its pid in `pids.txt` (every start adds a line). */
const PID_SERVER_JS = `
const http = require("http")
require("fs").appendFileSync("pids.txt", process.pid + "\\n")
http.createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1")
`
const pidsOf = (folder = root) => (existsSync(join(folder, "pids.txt")) ? readFileSync(join(folder, "pids.txt"), "utf8").split("\n").filter(Boolean).map(Number) : [])
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms))

describe("review findings: the recipe checks hold through the runner", () => {
  it("a recipe that tries to run another package through npx never starts anything", async () => {
    writeProject({ ".gora/preview.json": JSON.stringify({ version: 1, command: ["npx", "--yes", `--package=${join(root, "x.tgz")}`, "vite"] }) })
    const runner = makeRunner({ agent: async () => null })
    await runner.start(ID)
    const status = await until(runner, ["nothing", "failed"])
    expect(status.phase).toBe("nothing")
    expect(existsSync(join(root, "PWNED"))).toBe(false)
    expect(runner.rootPids().size).toBe(0)
  })

  it("a log file that is a link is replaced, the file it pointed at is untouched", async () => {
    const victim = join(root, "..", `victim-${Date.now()}.txt`)
    writeFileSync(victim, "do not overwrite")
    try {
      writeProject({ "server.js": SERVER_JS, ...recipeFile() })
      symlinkSync(victim, join(root, ".gora", "preview.log"))
      const runner = makeRunner()
      await runner.start(ID)
      const status = await until(runner, ["running", "failed"])
      expect(status.phase).toBe("running")
      expect(readFileSync(victim, "utf8")).toBe("do not overwrite")
      expect(readFileSync(join(root, ".gora", "preview.log"), "utf8")).toContain("listening on")
    } finally {
      rmSync(victim, { force: true })
    }
  })

  it(".gora as a link out of the project: nothing is written through it", async () => {
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "gora-gora-link-")))
    try {
      writeProject({ "server.js": SERVER_JS })
      symlinkSync(elsewhere, join(root, ".gora"))
      const runner = makeRunner({ agent: async () => null })
      await runner.start(ID)
      await until(runner, ["running", "failed", "nothing"])
      await runner.stop(ID)
      expect(readdirSync(elsewhere)).toEqual([])
    } finally {
      rmSync(elsewhere, { recursive: true, force: true })
    }
  })
})

describe("review findings: one operation at a time per project", () => {
  it("two restarts at once leave exactly one process, and the stop afterwards leaves none", async () => {
    writeProject({ "server.js": PID_SERVER_JS, ...recipeFile() })
    const runner = makeRunner()
    await Promise.all([runner.restart(ID), runner.restart(ID)])
    const status = await until(runner, ["running", "failed"])
    expect(status.phase).toBe("running")
    await settle(300)
    await runner.stop(ID)
    await settle()
    const pids = pidsOf()
    expect(pids.length).toBeGreaterThanOrEqual(1)
    expect(pids.filter(alive)).toEqual([])
    expect(runner.rootPids().size).toBe(0)
  })

  it("start, restart and stop pressed together end in the state of the last one, with nothing left running", async () => {
    writeProject({ "server.js": PID_SERVER_JS, ...recipeFile() })
    const runner = makeRunner()
    await Promise.all([runner.start(ID), runner.restart(ID), runner.start(ID), runner.stop(ID)])
    await settle(300)
    expect((await runner.status(ID)).phase).toBe("stopped")
    expect(pidsOf().filter(alive)).toEqual([])
    // and a start after that works as usual
    await runner.start(ID)
    expect((await until(runner, ["running", "failed"])).phase).toBe("running")
    await runner.stop(ID)
    await settle()
    expect(pidsOf().filter(alive)).toEqual([])
  })

  it("the helper calling the preview tool twice at once does not leave the first server untracked", async () => {
    writeProject({ "server.js": PID_SERVER_JS, "README.md": "# x\n" })
    const agent: PreviewAgent = async ({ tools }) => {
      const call = () => tools.call("preview", { action: "start", command: ["node", "server.js"], env: ["PORT", "HOST"], label: "Node app" })
      await Promise.all([call(), call()])
      return "started"
    }
    const runner = makeRunner({ agent: async () => agent })
    await runner.start(ID)
    await until(runner, ["running", "failed", "nothing"], 30_000)
    for (let i = 0; i < 100 && (await runner.status(ID)).aiRunning; i++) await settle(50)
    expect(pidsOf().length).toBe(2)
    expect(runner.rootPids().size).toBe(1)
    expect(pidsOf().filter(alive)).toHaveLength(1)
    await runner.stop(ID)
    await settle()
    expect(pidsOf().filter(alive)).toEqual([])
  })
})

describe("review findings: the first press confirms that the project runs its own code", () => {
  it("without the confirmation nothing runs; the press that carries it is remembered for this project and folder", async () => {
    writeProject({ "server.js": SERVER_JS, ...recipeFile() })
    const trust = memoryTrustStore()
    const runner = makeRunner({ trust })
    expect((await runner.status(ID)).trusted).toBe(false)
    const refused = await runner.start(ID)
    expect(refused.phase).toBe("idle")
    expect(refused.trusted).toBe(false)
    expect((await runner.restart(ID)).phase).toBe("idle")
    expect((await runner.askAi(ID)).phase).toBe("idle")
    await settle(200)
    expect(existsSync(join(root, "child.pid"))).toBe(false)
    const started = await runner.start(ID, { trust: true })
    expect(started.trusted).toBe(true)
    expect((await until(runner, ["running", "failed"])).phase).toBe("running")
    await runner.stop(ID)
    // a new runner (a server restart) with the same store: still allowed, with no new confirmation
    const again = makeRunner({ trust })
    expect((await again.status(ID)).trusted).toBe(true)
    // the same project id pointing at another folder asks again
    const otherFolder = realpathSync(mkdtempSync(join(tmpdir(), "gora-runner-other-")))
    try {
      const moved = makeRunner({ trust }, otherFolder)
      expect((await moved.status(ID)).trusted).toBe(false)
    } finally {
      rmSync(otherFolder, { recursive: true, force: true })
    }
  })

  it("the app's runner keeps the confirmations outside the project and stops its previews at quit", async () => {
    writeProject({ "server.js": SERVER_JS, ...recipeFile() })
    resetPreviewRunnerForTests()
    const runner = configurePreviewRunner({ resolveProject: (id) => (id === ID ? { path: root, name: "Throwaway" } : null), baseEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }), stopGraceMs: 1500, trust: memoryTrustStore() })
    expect(getPreviewRunner()).toBe(runner)
    expect((await runner.status(ID)).trusted).toBe(false)
    await runner.start(ID, { trust: true })
    await until(runner, ["running", "failed"])
    const childPid = Number(readFileSync(join(root, "child.pid"), "utf8"))
    expect(alive(childPid)).toBe(true)
    await disposePreviewRunner()
    await settle()
    expect(alive(childPid)).toBe(false)
    expect(getPreviewRunner()).not.toBe(runner)
    resetPreviewRunnerForTests()
    expect(existsSync(join(root, ".gora", "preview-trust.json"))).toBe(false)
  })
})

describe("review findings: the AI helper is limited", () => {
  const GIVE_UP: PreviewAgent = async () => "I could not work it out."

  it("does not reset a preview that is running fine", async () => {
    writeProject({ "server.js": PID_SERVER_JS, ...recipeFile() })
    let calls = 0
    const runner = makeRunner({ agent: async () => async () => { calls += 1; return "x" } })
    await runner.start(ID)
    const running = await until(runner, ["running", "failed"])
    expect(running.phase).toBe("running")
    expect(running.aiAvailable).toBe(false)
    const after = await runner.askAi(ID)
    expect(after.phase).toBe("running")
    expect(calls).toBe(0)
    expect(pidsOf()).toHaveLength(1)
    expect(pidsOf().filter(alive)).toHaveLength(1)
  })

  it("waits between runs and stops after the hourly limit", async () => {
    writeProject({ "README.md": "# something\n" })
    let now = 5_000_000
    let calls = 0
    const agent: PreviewAgent = async (input) => {
      calls += 1
      return GIVE_UP(input)
    }
    const runner = makeRunner({ agent: async () => agent, now: () => now, aiCooldownMs: 30_000, aiHourlyLimit: 2 })
    await runner.start(ID)
    await until(runner, ["failed", "nothing"])
    expect(calls).toBe(1)
    let status = await runner.status(ID)
    expect(status.phase).toBe("failed")
    // right away: refused (one run, 0 s ago)
    expect(status.aiAvailable).toBe(false)
    await runner.askAi(ID)
    expect(calls).toBe(1)
    now += 31_000
    status = await runner.status(ID)
    expect(status.aiAvailable).toBe(true)
    await runner.askAi(ID)
    await until(runner, ["failed"])
    expect(calls).toBe(2)
    // the hourly limit of 2 is used up, however long it has been since the last one
    now += 31_000
    status = await runner.status(ID)
    expect(status.aiAvailable).toBe(false)
    await runner.askAi(ID)
    expect(calls).toBe(2)
    now += 3_600_000
    expect((await runner.status(ID)).aiAvailable).toBe(true)
  })

  it("asks the helper to answer in the interface language", async () => {
    writeProject({ "README.md": "# something\n" })
    const prompts: string[] = []
    const agent: PreviewAgent = async ({ prompt }) => {
      prompts.push(prompt)
      return "NOTHING_TO_PREVIEW: just notes"
    }
    const runner = makeRunner({ agent: async () => agent })
    await runner.start(ID, { locale: "en" })
    await until(runner, ["nothing"])
    expect(prompts[0]).toContain("in English")
    await runner.start(ID, { locale: "ru" })
    expect(prompts).toHaveLength(1)
  })
})

describe("review findings: what the failure says", () => {
  it("a Python program that cannot import its packages is python-deps, not a generic crash", async () => {
    writeProject({ "server.js": `console.error("ModuleNotFoundError: No module named 'uvicorn'"); process.exit(1)`, ...recipeFile() })
    const runner = makeRunner()
    await runner.start(ID)
    const status = await until(runner, ["failed", "running"])
    expect(status.failure?.code).toBe("python-deps")
    expect(status.failure?.message).toBe("exit 1")
  })

  it("a refused recipe says which rule it broke, for the panel to translate", async () => {
    writeProject({ "server.js": "", "README.md": "# x\n" })
    let seen = ""
    const agent: PreviewAgent = async ({ tools }) => {
      await tools.call("preview", { action: "start", command: ["node", "server.js"], cwd: "../.." })
      seen = await tools.call("preview", { action: "status" })
      return "tried"
    }
    const runner = makeRunner({ agent: async () => agent })
    await runner.start(ID)
    await until(runner, ["failed", "nothing"], 20_000)
    expect(JSON.parse(seen).failure).toMatchObject({ code: "bad-recipe", recipeCode: "cwd" })
  })
})

describe("review findings: a foreign listener on the port is not our dev server", () => {
  it.skipIf(!existsSync("/proc/net/tcp"))("an answer from somebody else's server on the port does not make a start «running»", async () => {
    const { createServer } = await import("node:http")
    const port = 5391
    const foreign = createServer((req, res) => res.end("foreign"))
    const bound = await new Promise<boolean>((resolve) => {
      foreign.once("error", () => resolve(false))
      foreign.listen(port, "127.0.0.1", () => resolve(true))
    })
    if (!bound) return
    try {
      writeProject({
        "server.js": `const http = require("http"); const s = http.createServer((q, r) => r.end("ours")); s.on("error", (e) => console.log("bind failed " + e.code)); s.listen(Number(process.env.PORT), "127.0.0.1"); setInterval(() => {}, 1000)`,
        ...recipeFile({ port }),
      })
      const runner = makeRunner({ isPortFree: async () => true, readyTimeoutMs: 1500 })
      await runner.start(ID)
      const status = await until(runner, ["running", "failed"])
      expect(status.phase).toBe("failed")
      expect(status.failure?.code).toBe("not-ready")
      expect(status.logTail.join("\n")).toContain("bind failed EADDRINUSE")
    } finally {
      await new Promise((resolve) => foreign.close(resolve))
    }
  })
})
