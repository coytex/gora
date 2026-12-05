import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { createHash, randomBytes } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { ExtError } from "../errors"
import { fetchPluginZip } from "../fetch-zip"
import { ZipError } from "../safe-zip"
import { fetchBytes, lookupFor, NetError, pinnedFetch } from "../../hub/net"
import { JUICE_ZIP } from "./zip-fixtures"

let server: Server
let base = ""
let hits: string[] = []
beforeEach(async () => {
  hits = []
  server = createServer((req, res) => {
    hits.push(req.url ?? "")
    if (req.url === "/ok.zip") { res.writeHead(200, { "content-type": "text/plain" }); return res.end(JUICE_ZIP) }
    if (req.url === "/page") { res.writeHead(200, { "content-type": "application/zip" }); return res.end("<html>a page, not an archive</html>") }
    if (req.url === "/huge") { res.writeHead(200, { "content-length": String(6 * 1024 * 1024) }); return res.end(randomBytes(1024)) }
    if (req.url === "/stream-huge") { res.writeHead(200); const chunk = Buffer.concat([Buffer.from("PK"), randomBytes(1 << 20)]); for (let i = 0; i < 7; i++) res.write(chunk); return res.end() }
    if (req.url === "/to-private") { res.writeHead(302, { location: "https://10.0.0.7/evil.zip" }); return res.end() }
    if (req.url === "/to-meta") { res.writeHead(302, { location: "https://169.254.169.254/latest/meta-data" }); return res.end() }
    if (req.url === "/to-http") { res.writeHead(302, { location: `http://localhost:${(server.address() as AddressInfo).port}/ok.zip` }); return res.end() }
    if (req.url === "/loop") { res.writeHead(302, { location: "/loop" }); return res.end() }
    if (req.url === "/hop1") { res.writeHead(302, { location: "/hop2" }); return res.end() }
    if (req.url === "/hop2") { res.writeHead(302, { location: "/ok.zip" }); return res.end() }
    if (req.url === "/slow") return void setTimeout(() => res.end(), 5000)
    res.writeHead(404); res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => { server.closeAllConnections?.(); await new Promise<void>((resolve) => server.close(() => resolve())) })

const LOCAL = { allowPrivate: ["127.0.0.1"] }

describe("downloading a plugin archive", () => {
  it("returns the bytes and their sha256, whatever Content-Type the server claims", async () => {
    const got = await fetchPluginZip(`${base}/ok.zip`, LOCAL)
    expect(got.bytes.equals(JUICE_ZIP)).toBe(true)
    expect(got.sha256).toBe(createHash("sha256").update(JUICE_ZIP).digest("hex"))
  })
  it("follows a few redirects", async () => {
    expect((await fetchPluginZip(`${base}/hop1`, LOCAL)).bytes.length).toBe(JUICE_ZIP.length)
    await expect(fetchPluginZip(`${base}/loop`, LOCAL)).rejects.toBeInstanceOf(ZipError)
  })
  it("refuses a body that is not an archive, whatever it is called", async () => {
    await expect(fetchPluginZip(`${base}/page`, LOCAL)).rejects.toMatchObject({ reason: "not_zip" })
    await expect(fetchPluginZip(`${base}/missing`, LOCAL)).rejects.toMatchObject({ reason: "not_zip" })
  })
  it("refuses more than 5 MB, by the declared length and by the streamed bytes", async () => {
    await expect(fetchPluginZip(`${base}/huge`, LOCAL)).rejects.toMatchObject({ reason: "too_large" })
    await expect(fetchPluginZip(`${base}/stream-huge`, LOCAL)).rejects.toMatchObject({ reason: "too_large" })
  })
  it("refuses a redirect to a private address (the owner's network, the cloud metadata address)", async () => {
    await expect(fetchPluginZip(`${base}/to-private`, LOCAL)).rejects.toMatchObject({ reason: "private_host" })
    await expect(fetchPluginZip(`${base}/to-meta`, LOCAL)).rejects.toMatchObject({ reason: "private_host" })
  })
  it("refuses a redirect to plain http and a plain http address", async () => {
    await expect(fetchPluginZip(`${base}/to-http`, LOCAL)).rejects.toBeInstanceOf(ZipError)
    await expect(fetchPluginZip(`${base}/ok.zip`, {})).rejects.toBeInstanceOf(ZipError)
    expect(hits).not.toContain("/ok.zip")
  })
  it("refuses a private address by name or by number without connecting", async () => {
    for (const url of ["https://127.0.0.1/a.zip", "https://[::1]/a.zip", "https://10.1.2.3/a.zip", "https://192.168.0.1/a.zip", "https://169.254.169.254/a.zip"]) {
      await expect(fetchPluginZip(url, {})).rejects.toBeInstanceOf(ExtError)
    }
    await expect(fetchPluginZip("https://rebind.example/a.zip", { resolver: async () => ["10.0.0.9"] })).rejects.toMatchObject({ reason: "private_host" })
    await expect(fetchPluginZip("https://mixed.example/a.zip", { resolver: async () => ["93.184.216.34", "127.0.0.1"] })).rejects.toMatchObject({ reason: "private_host" })
  })
  it("refuses credentials in the address, a non-http scheme and junk", async () => {
    await expect(fetchPluginZip("https://user:pass@example.com/a.zip")).rejects.toBeInstanceOf(ZipError)
    await expect(fetchPluginZip("ftp://example.com/a.zip")).rejects.toBeInstanceOf(ZipError)
    await expect(fetchPluginZip("nonsense")).rejects.toBeInstanceOf(ZipError)
  })
  it("gives up after the deadline", async () => {
    await expect(fetchBytes(`${base}/slow`, { maxBytes: 1000, timeoutMs: 300, net: LOCAL })).rejects.toMatchObject({ reason: "timeout" })
  })
})

describe("the pinned lookup", () => {
  it("resolves to the address it checked, and refuses what is not public", async () => {
    const lookup = lookupFor({ resolver: async () => ["93.184.216.34"] })
    expect(await new Promise((resolve) => lookup("ok.example", {}, (error, address) => resolve(error ? "error" : address)))).toBe("93.184.216.34")
    const all = await new Promise<unknown>((resolve) => lookup("ok.example", { all: true }, (_error, addresses) => resolve(addresses)))
    expect(all).toEqual([{ address: "93.184.216.34", family: 4 }])
    const refused = lookupFor({ resolver: async () => ["172.16.0.4"] })
    expect(await new Promise((resolve) => refused("rebind.example", {}, (error) => resolve((error as NetError).reason)))).toBe("private_host")
  })
  it("pinnedFetch does not follow redirects (the caller sees them)", async () => {
    const response = await pinnedFetch(LOCAL)(`${base}/hop1`)
    expect(response.status).toBe(302)
  })
})
