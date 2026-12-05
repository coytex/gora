// scripts/serve-web.mjs, the static server of dev:web / serve:web: a bad URL answers 400, a path outside dist answers 403, and the process stays up.
import { type ChildProcess, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const PORT = 5000 + Math.floor(Math.random() * 2000)
let base = ""
let child: ChildProcess

const get = (path: string) => new Promise<number>((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port: PORT, path, method: "GET" }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
  req.on("error", reject)
  req.end()
})

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "serve-web-"))
  mkdirSync(join(base, "dist"))
  mkdirSync(join(base, "dist-evil"))
  writeFileSync(join(base, "dist", "index.html"), "<html></html>")
  writeFileSync(join(base, "dist-evil", "secret.txt"), "secret")
  child = spawn(process.execPath, [join(__dirname, "../../scripts/serve-web.mjs")], { env: { ...process.env, GORA_WEB_DIST: join(base, "dist"), GORA_WEB_PORT: String(PORT) }, stdio: "pipe" })
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on("data", (chunk) => { if (String(chunk).includes("[serve-web]")) resolve() })
    child.on("exit", () => reject(new Error("serve-web exited")))
    setTimeout(() => reject(new Error("serve-web did not start")), 10_000)
  })
})

afterAll(() => {
  child?.kill()
  rmSync(base, { recursive: true, force: true })
})

describe("serve-web static files", () => {
  it("serves index.html for an unknown route", async () => {
    expect(await get("/some/route")).toBe(200)
  })
  it("answers 400 to a malformed percent escape and keeps serving", async () => {
    expect(await get("/%E0%A4%A")).toBe(400)
    expect(await get("/")).toBe(200)
  })
  it("answers 403 to a sibling directory that merely shares the dist prefix", async () => {
    expect(await get("/%2e%2e%2fdist-evil%2fsecret.txt")).toBe(403)
  })
})
