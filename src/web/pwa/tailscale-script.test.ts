// scripts/web-tailscale-serve.sh against a fake `tailscale` on PATH: it must refuse politely when Tailscale is missing or
// logged out, refuse while the server does not serve /app/, and otherwise call `tailscale serve` with the right target.
import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const SCRIPT = join(__dirname, "../../../scripts/web-tailscale-serve.sh")
const dir = mkdtempSync(join(tmpdir(), "ts-script-"))
const log = join(dir, "calls.log")
let upstream: Server
let upstreamUrl = ""
let upstreamStatus = 200

function fakeTailscale(state: string, name = "gora-box.tail1234.ts.net."): void {
  const json = JSON.stringify({ BackendState: state, Self: { DNSName: name } })
  writeFileSync(join(dir, "tailscale"), `#!/bin/sh\nif [ "$1" = "status" ] && [ "$2" = "--json" ]; then echo '${json}'; exit 0; fi\necho "$@" >> ${log}\n`)
  chmodSync(join(dir, "tailscale"), 0o755)
}

// Async on purpose: the fake upstream lives in this process, and a synchronous spawn would block it from answering curl.
function run(command: string, env: Record<string, string> = {}, withTailscale = true): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("bash", [SCRIPT, command], { env: { PATH: `${withTailscale ? dir + ":" : ""}/usr/bin:/bin`, GORA_TS_UPSTREAM: upstreamUrl, ...env } })
    let out = ""
    child.stdout.on("data", (chunk) => (out += chunk))
    child.stderr.on("data", (chunk) => (out += chunk))
    child.on("close", (code) => resolve({ code, out }))
  })
}

const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "")

beforeAll(async () => {
  upstream = createServer((_req, res) => res.writeHead(upstreamStatus).end("x"))
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`
})
afterAll(() => {
  upstream.close()
  rmSync(dir, { recursive: true, force: true })
})

describe("web-tailscale-serve.sh", () => {
  it("says what to install when tailscale is missing (exit 2)", async () => {
    const result = await run("up", {}, false)
    expect(result.code).toBe(2)
    expect(result.out).toContain("Tailscale не установлен")
  })

  it("asks the owner to log in when tailscale is not running an account (exit 3)", async () => {
    fakeTailscale("NeedsLogin")
    const result = await run("check")
    expect(result.code).toBe(3)
    expect(result.out).toContain("tailscale up")
  })

  it("check prints the tailnet name and the /app/ address", async () => {
    fakeTailscale("Running")
    const result = await run("check")
    expect(result.code).toBe(0)
    expect(result.out).toContain("https://gora-box.tail1234.ts.net/app/")
  })

  it("up refuses while the server does not answer /app/ with 200 (exit 4) and does not call serve", async () => {
    fakeTailscale("Running")
    upstreamStatus = 404
    const result = await run("up")
    expect(result.code).toBe(4)
    expect(calls()).not.toContain("serve")
  })

  it("up serves the loopback server over https when /app/ answers; GORA_TS_FORCE overrides the guard", async () => {
    fakeTailscale("Running")
    upstreamStatus = 200
    const ok = await run("up")
    expect(ok.code).toBe(0)
    expect(calls()).toContain(`serve --bg --https=443 ${upstreamUrl}`)
    upstreamStatus = 404
    rmSync(log)
    const forced = await run("up", { GORA_TS_FORCE: "1", GORA_TS_HTTPS_PORT: "8443" })
    expect(forced.code).toBe(0)
    expect(calls()).toContain(`serve --bg --https=8443 ${upstreamUrl}`)
    expect(forced.out).toContain("https://gora-box.tail1234.ts.net:8443/app/")
  })

  it("origin prints the allowlist line for the tailnet name", async () => {
    fakeTailscale("Running")
    expect((await run("origin")).out).toContain("GORA_WEB_ALLOWED_ORIGINS=https://gora-box.tail1234.ts.net")
  })

  it("falls back to 8443 when 443 is taken, and refuses an explicitly chosen taken port", async () => {
    upstreamStatus = 200
    fakeTailscale("Running")
    writeFileSync(join(dir, "ss"), "#!/bin/sh\necho 'State Recv-Q Send-Q Local Peer'\necho 'LISTEN 0 0 0.0.0.0:443 0.0.0.0:*'\n")
    chmodSync(join(dir, "ss"), 0o755)
    try {
      rmSync(log, { force: true })
      const auto = await run("up")
      expect(auto.code).toBe(0)
      expect(calls()).toContain("--https=8443")
      expect(auto.out).toContain(":8443/app/")
      rmSync(log, { force: true })
      const forced = await run("up", { GORA_TS_HTTPS_PORT: "443" })
      expect(forced.code).toBe(5)
      expect(calls()).not.toContain("serve")
    } finally {
      rmSync(join(dir, "ss"), { force: true })
    }
  })
})
