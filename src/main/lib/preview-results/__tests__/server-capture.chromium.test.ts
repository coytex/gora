/**
 * Real headless Chromium, real pages on a loopback port. Runs where a working Chromium exists (the server image with
 * the profile's Playwright browsers; set GORA_CHROMIUM / GORA_CHROMIUM_LIBS elsewhere), is skipped everywhere else.
 */
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { SHOT_MAX_HEIGHT, SHOT_MIN_HEIGHT } from "../../../../shared/preview-results"
import { captureDetailed, findBrowser, type BrowserInstall } from "../../chat-files/screenshot-tool"
import { snapPair } from "../../preview-host/snapper"
import { CaptureLimiter } from "../capture-limiter"
import { decodePngBitmap } from "../png-bitmap"
import { serverAgentSnap, snapFnFor } from "../server-capture"
import { spawnSync } from "node:child_process"

function workingBrowser(): BrowserInstall | null {
  let found: BrowserInstall | null = null
  try { found = findBrowser() } catch { return null }
  if (!found) return null
  const env = { ...process.env, ...(found.libraryPaths.length ? { LD_LIBRARY_PATH: found.libraryPaths.join(":") } : {}) }
  return spawnSync(found.executable, ["--version"], { env, timeout: 10_000 }).status === 0 ? found : null
}

const browser = workingBrowser()
const page = (color: string, extra = "") => `<!doctype html><title>Page ${color}</title><body style="margin:0;background:#fff"><div style="height:300px;background:${color}"></div>${extra}<p>hello</p>`

describe.skipIf(!browser)("server capture with a real headless Chromium", () => {
  let server: Server
  let base = ""
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/slow") return void setTimeout(() => { res.setHeader("content-type", "text/html"); res.end(page("#888")) }, 60_000).unref()
      res.setHeader("content-type", "text/html")
      if (req.url === "/tall") return void res.end(page("#123456", '<div style="height:6000px;background:#abcdef"></div>'))
      if (req.url === "/after") return void res.end(page("#2255cc", '<div style="height:400px;background:#cc2222"></div>'))
      res.end(page("#2255cc"))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))

  it("takes the four pictures of a before/after pair in the card format, with the differing region", async () => {
    const controller = new AbortController()
    const result = await snapPair({ before: `${base}/`, after: `${base}/after` }, snapFnFor(browser!, controller.signal))
    expect(Object.keys(result.shots).sort()).toEqual(["after-desktop", "after-phone", "before-desktop", "before-phone"])
    for (const data of Object.values(result.shots)) {
      const bitmap = decodePngBitmap(Buffer.from(data as string, "base64"))
      expect(bitmap).not.toBeNull()
      expect(bitmap!.height).toBeGreaterThanOrEqual(SHOT_MIN_HEIGHT)
      expect(bitmap!.height).toBeLessThanOrEqual(SHOT_MAX_HEIGHT)
    }
    expect(decodePngBitmap(Buffer.from(result.shots["after-desktop"]!, "base64"))!.width).toBe(1280)
    expect(decodePngBitmap(Buffer.from(result.shots["after-phone"]!, "base64"))!.width).toBe(390)
    const desktop = result.regions.desktop!
    expect(desktop.after.length).toBeGreaterThan(0)
    expect(desktop.beforeSize.w).toBe(1280)
  }, 120_000)

  it("a very tall page is cut at the picture limit", async () => {
    const { png } = await captureDetailed({ target: { kind: "url", url: `${base}/tall` }, width: 390, height: 900, fullPage: true, minHeight: SHOT_MIN_HEIGHT, maxHeight: SHOT_MAX_HEIGHT, allowFile: () => false, isAllowedUrlHost: async () => true }, browser!)
    expect(decodePngBitmap(png)!.height).toBe(SHOT_MAX_HEIGHT)
  }, 60_000)

  it("returns the page title, and refuses addresses that are not loopback", async () => {
    const { title } = await captureDetailed({ target: { kind: "url", url: `${base}/` }, width: 1280, height: 900, fullPage: true, allowFile: () => false, isAllowedUrlHost: async () => true }, browser!)
    expect(title).toBe("Page #2255cc")
    const limiter = new CaptureLimiter()
    const deps = { browser: async () => browser, sites: {} as never, save: (async () => ({ ok: true })) as never, limiter }
    expect(await serverAgentSnap({ chatId: "c", path: "/", url: "http://10.0.0.5:8080/", width: 390 }, deps)).toMatchObject({ ok: false, code: "failed" })
    const shot = await serverAgentSnap({ chatId: "c", path: "/", url: `${base}/`, width: 390 }, deps)
    expect(shot).toMatchObject({ ok: true, title: "Page #2255cc", url: `${base}/` })
  }, 60_000)

  it("a page that never loads is cut by the capture's time limit and leaves no browser behind", async () => {
    const started = Date.now()
    await expect(captureDetailed({ target: { kind: "url", url: `${base}/slow` }, width: 390, height: 900, fullPage: true, allowFile: () => false, isAllowedUrlHost: async () => true, timeoutMs: 4_000 }, browser!)).rejects.toThrow(/timed out/)
    expect(Date.now() - started).toBeLessThan(15_000)
    const left = spawnSync("pgrep", ["-f", "gora-shot-"]).stdout.toString().trim()
    expect(left).toBe("")
  }, 60_000)

  it("an abort signal (quit) kills the running browser at once", async () => {
    const controller = new AbortController()
    const taking = captureDetailed({ target: { kind: "url", url: `${base}/slow` }, width: 390, height: 900, fullPage: true, allowFile: () => false, isAllowedUrlHost: async () => true, signal: controller.signal }, browser!)
    setTimeout(() => controller.abort(), 1_500)
    await expect(taking).rejects.toThrow(/cancelled/)
    expect(spawnSync("pgrep", ["-f", "gora-shot-"]).stdout.toString().trim()).toBe("")
  }, 60_000)
})
