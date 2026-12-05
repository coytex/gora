import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PreviewRunnerPhase, PreviewRunnerStatus } from "../../../../shared/preview-runner"
import { PreviewRunner, type PreviewRunnerDeps } from "../runner"

vi.setConfig({ testTimeout: 30_000 })
const VALUE = "sk-ant-api03-Zk3Qm9vTx2LpR7sWb4NcY8dHf1"
let root = ""
const runners: PreviewRunner[] = []

const SERVER_JS = `
const http = require("http")
http.createServer((req, res) => res.end("ok")).listen(Number(process.env.PORT), "127.0.0.1", () => {
  console.log("secret=" + process.env.MY_SECRET)
  console.log("b64=" + Buffer.from(process.env.MY_SECRET).toString("base64"))
  console.log("port=" + process.env.PORT)
})
`

function makeRunner(overrides: Partial<PreviewRunnerDeps>): PreviewRunner {
  const runner = new PreviewRunner({
    resolveProject: (id) => (id === "p1" ? { path: root, name: "T" } : null),
    baseEnv: () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
    readyTimeoutMs: 15_000,
    stopGraceMs: 1500,
    ...overrides,
  })
  runners.push(runner)
  return runner
}
async function until(runner: PreviewRunner, phases: PreviewRunnerPhase[]): Promise<PreviewRunnerStatus> {
  const deadline = Date.now() + 20_000
  for (;;) {
    const status = await runner.status("p1")
    if (phases.includes(status.phase)) return status
    if (Date.now() > deadline) throw new Error(`still ${status.phase}`)
    await new Promise((r) => setTimeout(r, 60))
  }
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "gora-runner-secrets-")))
  mkdirSync(join(root, ".gora"), { recursive: true })
  writeFileSync(join(root, "server.js"), SERVER_JS)
  writeFileSync(join(root, ".gora/preview.json"), JSON.stringify({ version: 1, label: "App", command: ["node", "server.js"], env: ["PORT", "HOST"] }))
})
afterEach(async () => {
  await Promise.all(runners.splice(0).map((r) => r.dispose()))
  rmSync(root, { recursive: true, force: true })
})

describe("preview runner and secrets", () => {
  it("passes the project's secrets as env, keeps the recipe's PORT, and redacts log lines", async () => {
    const runner = makeRunner({
      secretsEnv: (key): Record<string, string> => (key === "p1" ? { MY_SECRET: VALUE, PORT: "1" } : {}),
      redactLog: (_key, line) => line.split(VALUE).join("[secret:MY_SECRET]").split(Buffer.from(VALUE).toString("base64")).join("[secret:MY_SECRET]"),
    })
    await runner.start("p1")
    const status = await until(runner, ["running", "failed"])
    expect(status.phase).toBe("running")
    const logs = (await runner.logs("p1")).join("\n")
    expect(logs).toContain("secret=[secret:MY_SECRET]")
    expect(logs).toContain("b64=[secret:MY_SECRET]")
    expect(logs).toContain(`port=${status.port}`)
    expect(logs).not.toContain(VALUE)
    expect(JSON.stringify(status.logTail)).not.toContain(VALUE)
    expect(readFileSync(join(root, ".gora", "preview.log"), "utf8")).not.toContain(VALUE)
  })
})
