/**
 * End to end on a real machine, in throwaway folders (never an owner project):
 * a tiny Vite app and a tiny FastAPI app. «Запустить превью» is the runner's
 * `start`; the proof is that the started port answers through the server's own
 * preview proxy (createPreviewHandler + the project-port rule, fed by a real
 * procfs scan), and the timings.
 *
 * Needs network (npm, PyPI, GitHub for the uv binary). Skipped in the normal suite:
 *   GORA_PREVIEW_E2E=1 npm test src/main/lib/preview-runner/__tests__/preview-runner.e2e
 */
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request, type Server } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { createPreviewHandler } from "../../../../server/preview-http"
import { scanListeningPorts } from "../../preview/port-scan"
import { PreviewPorts } from "../../preview/preview-ports"
import { resetPythonToolsForTests } from "../detect"
import { PreviewRunner } from "../runner"

const enabled = process.env.GORA_PREVIEW_E2E === "1"
const timings: Record<string, number> = {}

function fetchVia(proxyPort: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port: proxyPort, path }, (res) => {
      let body = ""
      res.on("data", (chunk) => (body += chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
    })
      .on("error", reject)
      .end()
  })
}

describe.skipIf(!enabled)("preview runner end to end (throwaway projects)", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gora-preview-e2e-")))
  const vite = join(root, "vite-app")
  const api = join(root, "fastapi-app")
  const bin = join(root, "bin")
  let proxy: Server | null = null
  let runner: PreviewRunner | null = null

  afterAll(async () => {
    await runner?.dispose()
    proxy?.close()
    rmSync(root, { recursive: true, force: true })
    console.log(`[preview-e2e] timings (ms): ${JSON.stringify(timings)}`)
  })

  it("starts a Vite app and a FastAPI app from one button each and shows both through the preview proxy", async () => {
    mkdirSync(vite)
    mkdirSync(api)
    mkdirSync(bin)
    writeFileSync(join(vite, "package.json"), JSON.stringify({ name: "e2e-vite", private: true, version: "0.0.0", type: "module", scripts: { dev: "vite" }, devDependencies: { vite: "5.4.11" } }))
    writeFileSync(join(vite, "index.html"), '<!doctype html><html><body><div id="app">vite e2e</div><script type="module" src="/main.js"></script></body></html>')
    writeFileSync(join(vite, "main.js"), 'document.getElementById("app").textContent = "hello from vite"\n')
    writeFileSync(join(api, "requirements.txt"), "fastapi==0.115.6\nuvicorn==0.34.0\n")
    writeFileSync(join(api, "main.py"), 'from fastapi import FastAPI\n\napp = FastAPI()\n\n@app.get("/")\ndef index():\n    return {"hello": "from fastapi"}\n')

    // The server image has python3 but no pip, no venv and no uv: this machine gets uv's single binary for the test.
    const started = Date.now()
    execFileSync("sh", ["-c", `curl -fsSL https://github.com/astral-sh/uv/releases/download/0.5.14/uv-x86_64-unknown-linux-gnu.tar.gz | tar -xz -C ${bin} --strip-components=1`], { stdio: "pipe" })
    chmodSync(join(bin, "uv"), 0o755)
    timings.fetchUv = Date.now() - started
    process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`
    resetPythonToolsForTests()

    const paths: Record<string, string> = { vite, api }
    runner = new PreviewRunner({ resolveProject: (id) => (paths[id] ? { path: paths[id]!, name: id } : null), readyTimeoutMs: 120_000 })
    const ports = new PreviewPorts({
      scan: () => scanListeningPorts(),
      roots: () => Object.entries(paths).map(([projectId, path]) => ({ projectId, path })),
      manual: { read: () => ({}), write: () => {} },
      selfPid: process.pid,
      trustedPids: () => runner!.rootPids(),
      cacheMs: 100,
    })
    const handler = createPreviewHandler({ decide: (port) => ports.decide(port) })
    proxy = createServer((req, res) => void handler.http(req, res, new URL(req.url ?? "/", "http://x").pathname))
    await new Promise<void>((resolve) => proxy!.listen(0, "127.0.0.1", resolve))
    const proxyPort = (proxy.address() as { port: number }).port

    for (const [id, expectation] of [["vite", /vite e2e/], ["api", /from fastapi/]] as const) {
      const key = id === "vite" ? "viteFirstStart" : "fastapiFirstStart"
      const pressed = Date.now()
      const first = await runner.start(id === "vite" ? "vite" : "api")
      expect(first.phase).not.toBe("failed")
      let status = first
      const seen: string[] = []
      while (status.phase !== "running" && status.phase !== "failed") {
        await new Promise((resolve) => setTimeout(resolve, 100))
        status = await runner.status(id === "vite" ? "vite" : "api")
        const last = status.steps.at(-1)
        const mark = last ? `${last.code}:${last.state}` : status.phase
        if (seen.at(-1) !== mark) seen.push(mark)
        if (Date.now() - pressed > 240_000) throw new Error(`timeout: ${status.logTail.join(" | ")}`)
      }
      timings[key] = Date.now() - pressed
      console.log(`[preview-e2e] ${id}: ${status.phase} in ${timings[key]} ms, port ${status.port}, steps ${seen.join(" > ")}\n${status.logTail.slice(-6).join("\n")}`)
      expect(status.phase, status.logTail.join("\n")).toBe("running")
      const projectId = id === "vite" ? "vite" : "api"
      const viaProxy = await fetchVia(proxyPort, `/preview/${status.port}/`)
      expect(viaProxy.status).toBe(200)
      expect(viaProxy.body).toMatch(expectation)
      if (id === "vite") {
        const client = await fetchVia(proxyPort, `/preview/${status.port}/@vite/client`)
        expect(client.status).toBe(200)
        const main = await fetchVia(proxyPort, `/preview/${status.port}/main.js`)
        expect(main.body).toContain("hello from vite")
      }
      expect(status.previewPath).toBe(`/preview/${status.port}/`)
      expect((await ports.decide(status.port!)).allowed).toBe(true)
      expect((await ports.listForProject(projectId)).map((entry) => entry.port)).toContain(status.port)
    }

    // a restart is one call and the page comes back; the second start of an installed app is fast
    const restarted = Date.now()
    await runner.restart("vite")
    let again = await runner.status("vite")
    while (again.phase !== "running" && again.phase !== "failed") {
      await new Promise((resolve) => setTimeout(resolve, 100))
      again = await runner.status("vite")
    }
    timings.viteRestart = Date.now() - restarted
    expect(again.phase).toBe("running")
    expect((await fetchVia(proxyPort, `/preview/${again.port}/`)).body).toMatch(/vite e2e/)

    const stopped = Date.now()
    await runner.stop("vite")
    await runner.stop("api")
    timings.stopBoth = Date.now() - stopped
    // nothing listens any more: the proxy refuses (not a project port) or reports it down
    expect([403, 502]).toContain((await fetchVia(proxyPort, `/preview/${again.port}/`)).status)
  }, 600_000)
})
