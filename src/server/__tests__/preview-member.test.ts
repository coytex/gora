/** A team member opens only the dev servers of projects shared with them (../preview-http.ts memberMay). */
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createPreviewHandler, type PreviewCaller } from "../preview-http"

let dev: Server
let front: Server
let devPort = 0
let frontPort = 0
const caller: { current: PreviewCaller | undefined } = { current: undefined }
const projectOf: { current: string | null } = { current: "shared" }

beforeAll(async () => {
  dev = createServer((_req, res) => { res.writeHead(200, { "Content-Type": "text/plain" }); res.end("dev ok") })
  await new Promise<void>((resolve) => dev.listen(0, "127.0.0.1", resolve))
  devPort = (dev.address() as AddressInfo).port
  const preview = createPreviewHandler({
    decide: async () => ({ allowed: true, host: "127.0.0.1", projectId: projectOf.current }),
    memberMay: (_memberId, projectId) => projectId === "shared",
    log: () => undefined,
  })
  front = createServer((req, res) => { void preview.http(req, res, new URL(req.url ?? "/", "http://x").pathname, caller.current) })
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve))
  frontPort = (front.address() as AddressInfo).port
})
afterAll(() => { dev.close(); front.close() })

const get = async () => (await fetch(`http://127.0.0.1:${frontPort}/preview/${devPort}/`))

describe("preview proxy for members", () => {
  it("opens a port of a shared project for a member", async () => {
    caller.current = { permissions: { memberId: "m1" } }; projectOf.current = "shared"
    expect((await get()).status).toBe(200)
  })
  it("refuses a port of a project not shared with the member, and one on no known project", async () => {
    caller.current = { permissions: { memberId: "m1" } }
    projectOf.current = "owner-only"
    expect((await get()).status).toBe(403)
    projectOf.current = null
    expect((await get()).status).toBe(403)
  })
  it("leaves the owner alone", async () => {
    caller.current = { permissions: {} }; projectOf.current = "owner-only"
    expect((await get()).status).toBe(200)
  })
})
