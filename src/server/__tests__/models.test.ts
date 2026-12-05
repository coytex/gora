import { createHash } from "node:crypto"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createModelsHandler } from "../models"

let dir: string
let server: Server
let url: string
const body = Buffer.from("PK\u0003\u0004 fake vosk model bytes 0123456789")
const sha = createHash("sha256").update(body).digest("hex")

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gora-models-"))
  await mkdir(join(dir, "models"))
  await writeFile(join(dir, "models", "vosk-model-small-ru-0.22.zip"), body)
  await writeFile(join(dir, "secret.txt"), "nope")
  await symlink(join(dir, "secret.txt"), join(dir, "models", "link.zip"))
  const handler = createModelsHandler({ modelsDir: join(dir, "models"), log: () => {} })
  server = createServer((req, res) => { void handler(req, res, new URL(req.url!, "http://x").pathname) })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => { await new Promise((done) => server.close(done)); await rm(dir, { recursive: true, force: true }) })

describe("GET /models/<file>", () => {
  it("serves the model with sha256 ETag, Range and 304", async () => {
    const whole = await fetch(`${url}/models/vosk-model-small-ru-0.22.zip`)
    expect(whole.status).toBe(200)
    expect(whole.headers.get("content-type")).toBe("application/zip")
    expect(whole.headers.get("etag")).toBe(`"${sha}"`)
    expect(whole.headers.get("x-content-sha256")).toBe(sha)
    expect(Buffer.from(await whole.arrayBuffer()).equals(body)).toBe(true)
    const part = await fetch(`${url}/models/vosk-model-small-ru-0.22.zip`, { headers: { Range: "bytes=4-9" } })
    expect(part.status).toBe(206)
    expect(part.headers.get("content-range")).toBe(`bytes 4-9/${body.length}`)
    expect((await fetch(`${url}/models/vosk-model-small-ru-0.22.zip`, { headers: { "If-None-Match": `"${sha}"` } })).status).toBe(304)
    expect((await fetch(`${url}/models/vosk-model-small-ru-0.22.zip`, { headers: { Range: "bytes=999999-" } })).status).toBe(416)
  })

  it("refuses paths, symlinks and unknown files", async () => {
    for (const p of ["../secret.txt", "%2e%2e%2Fsecret.txt", "link.zip", "missing.zip", ""])
      expect((await fetch(`${url}/models/${p}`)).status, p).toBe(404)
    expect((await fetch(`${url}/models/vosk-model-small-ru-0.22.zip`, { method: "POST" })).status).toBe(405)
  })
})
