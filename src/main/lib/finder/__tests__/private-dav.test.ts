import { describe, expect, it } from "vitest"
import { createHash } from "node:crypto"
import { createPrivateDavServer, type PrivateDavBackend, type PrivateEntry } from "../private-dav"

const md5 = (value: string) => createHash("md5").update(value).digest("hex")
function authorization(method: string, path: string, challenge: string, username: string, password: string, nc = "00000001") {
  const realm = /realm="([^"]+)"/.exec(challenge)![1], nonce = /nonce="([^"]+)"/.exec(challenge)![1], cnonce = "test-client"
  const response = md5(`${md5(`${username}:${realm}:${password}`)}:${nonce}:${nc}:${cnonce}:auth:${md5(`${method}:${path}`)}`)
  return `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${path}", qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}"`
}
function setup() {
  let unlocked = true, version = "v1", data = Buffer.from("private bytes")
  const entries: PrivateEntry[] = [{ id: "f1", name: "private.txt", parentId: null, kind: "file", version: "v1", size: data.length, modifiedAt: 1 }]
  const backend: PrivateDavBackend = {
    isUnlocked: () => unlocked,
    list: async () => entries.map((entry) => ({ ...entry, version })),
    async read() { if (!unlocked) throw new Error("locked"); return Buffer.from(data) },
    async write(input) { if (input.expectedVersion && input.expectedVersion !== version) throw Object.assign(new Error("conflict"), { code: "CAS_CONFLICT" }); const chunks: Uint8Array[] = []; for await (const chunk of input.body) chunks.push(Buffer.from(chunk)); data = Buffer.concat(chunks); version = "v2" },
    async mkdir() {}, async move() {}, async remove() {},
  }
  return { backend, lock() { unlocked = false }, current() { return data.toString() } }
}
describe("authenticated private DAV boundary", () => {
  it("rejects unauthenticated access, replay and requests after locking", async () => {
    const fixture = setup(), server = await createPrivateDavServer({ backend: fixture.backend })
    try {
      const session = server.sessionForNativeMount(), path = new URL(session.url).pathname + "private.txt"
      expect((await fetch(session.url, { headers: { origin: "https://untrusted.example" } })).status).toBe(403)
      const challenge = await fetch(session.url)
      expect(challenge.status).toBe(401)
      const auth = authorization("GET", path, challenge.headers.get("www-authenticate")!, session.username, session.password)
      const read = await fetch(new URL(path, session.url), { headers: { authorization: auth } })
      expect(await read.text()).toBe("private bytes")
      expect((await fetch(new URL(path, session.url), { headers: { authorization: auth } })).status).toBe(401)
      fixture.lock()
      const locked = await fetch(new URL(path, session.url), { headers: { authorization: authorization("GET", path, challenge.headers.get("www-authenticate")!, session.username, session.password, "00000002") } })
      expect(locked.status).toBe(423)
    } finally { await server.close() }
  })
  it("authenticates Finder writes, enforces If-Match and never accepts cross-session MOVE", async () => {
    const fixture = setup(), server = await createPrivateDavServer({ backend: fixture.backend })
    try {
      const session = server.sessionForNativeMount(), path = new URL(session.url).pathname + "private.txt"
      const challenge = (await fetch(session.url)).headers.get("www-authenticate")!
      const put = (version: string, nc: string) => fetch(new URL(path, session.url), { method: "PUT", headers: { authorization: authorization("PUT", path, challenge, session.username, session.password, nc), "if-match": `"${version}"` }, body: "changed" })
      expect((await put("wrong", "00000001")).status).toBe(412)
      expect(fixture.current()).toBe("private bytes")
      expect((await put("v1", "00000002")).status).toBe(204)
      expect(fixture.current()).toBe("changed")
      const moved = await fetch(new URL(path, session.url), { method: "MOVE", headers: { authorization: authorization("MOVE", path, challenge, session.username, session.password, "00000003"), destination: "http://127.0.0.1:1/unrelated" } })
      expect(moved.status).toBe(403)
    } finally { await server.close() }
  })
  it("quiescence denies new decrypting operations", async () => {
    const fixture = setup(), server = await createPrivateDavServer({ backend: fixture.backend })
    try {
      server.beginQuiesce()
      expect(server.status()).toMatchObject({ accepting: false, activeRequests: 0 })
      const session = server.sessionForNativeMount()
      expect((await fetch(session.url, { method: "PROPFIND" })).status).toBe(423)
      await server.waitForIdle(100)
    } finally { await server.close() }
  })
  it("keeps an encrypted import pending after its HTTP client disconnects", async () => {
    const fixture = setup(), originalWrite = fixture.backend.write
    let signalStarted!: () => void, release!: () => void
    const started = new Promise<void>((resolve) => { signalStarted = resolve }), held = new Promise<void>((resolve) => { release = resolve })
    // The write-back queue spools the body first, then finishes its encrypted work.
    fixture.backend.write = async (input) => { const chunks: Uint8Array[] = []; for await (const chunk of input.body) chunks.push(Buffer.from(chunk)); signalStarted(); await held; await originalWrite({ ...input, body: (async function* () { yield* chunks })() }) }
    const server = await createPrivateDavServer({ backend: fixture.backend }), controller = new AbortController()
    try {
      const session = server.sessionForNativeMount(), path = new URL(session.url).pathname + "private.txt", challenge = (await fetch(session.url)).headers.get("www-authenticate")!
      const request = fetch(new URL(path, session.url), { method: "PUT", headers: { authorization: authorization("PUT", path, challenge, session.username, session.password), "if-match": '"v1"' }, body: "changed", signal: controller.signal }).catch(() => null)
      await started; server.beginQuiesce(); controller.abort(); await request
      await expect(server.waitForIdle(10)).rejects.toThrow(/in progress/i)
      expect(server.status().activeRequests).toBe(1)
      release(); await server.waitForIdle(1000)
      expect(fixture.current()).toBe("changed")
    } finally { release(); await server.close() }
  })
})
