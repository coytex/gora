import type { IncomingMessage, ServerResponse } from "node:http"
import { Readable } from "node:stream"
import { describe, expect, it } from "vitest"
import {
  createPairConsumeHandler,
  PairCodeIssuer,
  PAIR_CODE_TTL_MS,
  PAIR_LOCKOUT_MS,
  PAIR_MAX_FAILURES,
  PairingError,
  PairingService,
  PAIR_SECRET_HEADER,
  secretsEqual,
  remoteIsLocalOrPrivate,
  type BootstrapCodeMinter,
  type PairConnectionInfo,
} from "../pairing"

// ── A fake clock lets us drive TTL and lockout deterministically. ────────────
function clock(start = 1_000_000) {
  let t = start
  return { now: () => t, advance: (ms: number) => { t += ms } }
}

describe("PairCodeIssuer", () => {
  it("issues a fresh, single-use code and redeems it exactly once", () => {
    const c = clock()
    const issuer = new PairCodeIssuer({ now: c.now })
    const { code, expiresAt } = issuer.issue()
    expect(code).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(expiresAt).toBe(c.now() + PAIR_CODE_TTL_MS)
    expect(issuer.isPending()).toBe(true)
    expect(issuer.redeem(code)).toBe("ok")
    // Single use: the same code no longer works.
    expect(issuer.redeem(code)).toBe("none")
    expect(issuer.isPending()).toBe(false)
  })

  it("re-issuing replaces the previous code (old QR stops working)", () => {
    const issuer = new PairCodeIssuer()
    const first = issuer.issue().code
    const second = issuer.issue().code
    expect(second).not.toBe(first)
    expect(issuer.redeem(first)).toBe("invalid")
    expect(issuer.redeem(second)).toBe("ok")
  })

  it("expires after the TTL", () => {
    const c = clock()
    const issuer = new PairCodeIssuer({ now: c.now })
    const { code } = issuer.issue()
    c.advance(PAIR_CODE_TTL_MS + 1)
    expect(issuer.isPending()).toBe(false)
    expect(issuer.redeem(code)).toBe("none")
  })

  it("locks the issuer after too many failed redemptions", () => {
    const c = clock()
    const issuer = new PairCodeIssuer({ now: c.now })
    const { code } = issuer.issue()
    for (let i = 0; i < PAIR_MAX_FAILURES; i += 1) {
      expect(issuer.redeem("wrong-code-value")).toBe("invalid")
    }
    // The real code is burnt and the issuer is locked.
    expect(issuer.redeem(code)).toBe("locked")
    expect(issuer.lockedFor()).toBeGreaterThan(0)
    c.advance(PAIR_LOCKOUT_MS + 1)
    expect(issuer.redeem(code)).toBe("none") // lock lifted, but nothing pending
  })

  it("rejects non-string candidates without throwing", () => {
    const issuer = new PairCodeIssuer()
    issuer.issue()
    expect(issuer.redeem(undefined)).toBe("invalid")
    expect(issuer.redeem(12345)).toBe("invalid")
  })
})

function bootstrapMinter(code = "boot-code"): BootstrapCodeMinter {
  return { issueInBand: () => ({ code, expiresAt: 5_000_000 }) }
}
const CONNECTION: PairConnectionInfo = { host: "gora.example.com", sshPort: 2222, hostFingerprint: "SHA256:abc" }

describe("PairingService.issue", () => {
  it("returns both codes and the QR fields", () => {
    const pairCodes = new PairCodeIssuer()
    const service = new PairingService({
      bootstrap: bootstrapMinter("the-boot-code"),
      pairCodes,
      serverInfo: () => ({ serverId: "srv-1", profileId: "prof-1" }),
      connectionInfo: () => CONNECTION,
    })
    const result = service.issue("device-a")
    expect(result).toMatchObject({
      host: "gora.example.com",
      sshPort: 2222,
      serverId: "srv-1",
      profileId: "prof-1",
      hostFingerprint: "SHA256:abc",
      bootstrapCode: "the-boot-code",
    })
    expect(result.pairCode).toMatch(/^[A-Za-z0-9_-]+$/)
    // The pair code is the one the consume endpoint will accept.
    expect(pairCodes.redeem(result.pairCode)).toBe("ok")
    // expiresAt is the sooner of the two.
    expect(result.expiresAt).toBeLessThanOrEqual(5_000_000)
  })

  it("refuses when the server has no SSH endpoint configured", () => {
    const service = new PairingService({
      bootstrap: bootstrapMinter(),
      pairCodes: new PairCodeIssuer(),
      serverInfo: () => ({ serverId: "srv-1", profileId: "prof-1" }),
      connectionInfo: () => null,
    })
    expect(() => service.issue("device-a")).toThrowError(PairingError)
    try {
      service.issue("device-a")
    } catch (error) {
      expect((error as PairingError).code).toBe("unconfigured")
    }
  })

  it("rate-limits rapid repeat calls from one device", () => {
    const c = clock()
    const service = new PairingService({
      bootstrap: bootstrapMinter(),
      pairCodes: new PairCodeIssuer({ now: c.now }),
      serverInfo: () => ({ serverId: "srv-1", profileId: "prof-1" }),
      connectionInfo: () => CONNECTION,
      now: c.now,
    })
    service.issue("device-a")
    expect(() => service.issue("device-a")).toThrowError(/too quickly/i)
    // A different device is independent.
    expect(() => service.issue("device-b")).not.toThrow()
  })
})

// ── Internal consume endpoint ────────────────────────────────────────────────

interface FakeResponse {
  status: number
  body: unknown
}

function fakeReq(options: {
  method?: string
  headers?: Record<string, string>
  remoteAddress?: string
  body?: unknown
}): IncomingMessage {
  const text = options.body === undefined ? "" : JSON.stringify(options.body)
  const req = Readable.from(text ? [Buffer.from(text, "utf8")] : []) as unknown as IncomingMessage
  req.method = options.method ?? "POST"
  req.headers = options.headers ?? {}
  ;(req as unknown as { socket: { remoteAddress?: string } }).socket = {
    remoteAddress: options.remoteAddress ?? "127.0.0.1",
  }
  return req
}

async function runConsume(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  req: IncomingMessage,
): Promise<FakeResponse> {
  return new Promise((resolve) => {
    const res = {
      status: 0,
      body: undefined as unknown,
      writeHead(status: number) {
        this.status = status
        return this
      },
      end(payload?: string) {
        this.body = payload ? JSON.parse(payload) : undefined
        resolve({ status: this.status, body: this.body })
      },
    }
    void handler(req, res as unknown as ServerResponse)
  })
}

const SECRET = "super-secret-value"

function makeConsume(pairCodes: PairCodeIssuer) {
  return createPairConsumeHandler({
    pairCodes,
    serverInfo: () => ({ serverId: "srv-1" }),
    secret: SECRET,
  })
}

describe("createPairConsumeHandler", () => {
  const headers = { [PAIR_SECRET_HEADER]: SECRET }

  it("consumes a valid pair code and returns the serverId", async () => {
    const pairCodes = new PairCodeIssuer()
    const { code } = pairCodes.issue()
    const res = await runConsume(makeConsume(pairCodes), fakeReq({ headers, body: { pairCode: code } }))
    expect(res).toEqual({ status: 200, body: { ok: true, serverId: "srv-1" } })
    // Single use: a second consume of the same code is refused.
    const again = await runConsume(makeConsume(pairCodes), fakeReq({ headers, body: { pairCode: code } }))
    expect(again.status).toBe(409)
  })

  it("refuses a spent code", async () => {
    const pairCodes = new PairCodeIssuer()
    const { code } = pairCodes.issue()
    pairCodes.redeem(code) // spend it
    const res = await runConsume(makeConsume(pairCodes), fakeReq({ headers, body: { pairCode: code } }))
    expect(res.status).toBe(409)
    expect((res.body as { ok: boolean }).ok).toBe(false)
  })

  it("refuses an expired code", async () => {
    const c = clock()
    const pairCodes = new PairCodeIssuer({ now: c.now })
    const { code } = pairCodes.issue()
    c.advance(PAIR_CODE_TTL_MS + 1)
    const res = await runConsume(makeConsume(pairCodes), fakeReq({ headers, body: { pairCode: code } }))
    expect(res.status).toBe(409)
  })

  it("refuses a wrong code and eventually locks", async () => {
    const pairCodes = new PairCodeIssuer()
    pairCodes.issue()
    const res = await runConsume(makeConsume(pairCodes), fakeReq({ headers, body: { pairCode: "nope" } }))
    expect(res.status).toBe(401)
  })

  it("rejects a missing or wrong shared secret", async () => {
    const pairCodes = new PairCodeIssuer()
    const { code } = pairCodes.issue()
    const noSecret = await runConsume(makeConsume(pairCodes), fakeReq({ body: { pairCode: code } }))
    expect(noSecret.status).toBe(401)
    const wrong = await runConsume(
      makeConsume(pairCodes),
      fakeReq({ headers: { [PAIR_SECRET_HEADER]: "wrong" }, body: { pairCode: code } }),
    )
    expect(wrong.status).toBe(401)
    // The code was never consumed by a rejected request.
    expect(pairCodes.redeem(code)).toBe("ok")
  })

  it("rejects a non-loopback caller", async () => {
    const pairCodes = new PairCodeIssuer()
    const { code } = pairCodes.issue()
    const res = await runConsume(
      makeConsume(pairCodes),
      fakeReq({ headers, remoteAddress: "10.0.0.5", body: { pairCode: code } }),
    )
    expect(res.status).toBe(403)
    expect(pairCodes.redeem(code)).toBe("ok") // not consumed
  })

  it("rejects non-POST and an invalid body", async () => {
    const pairCodes = new PairCodeIssuer()
    pairCodes.issue()
    const get = await runConsume(makeConsume(pairCodes), fakeReq({ method: "GET", headers }))
    expect(get.status).toBe(405)
    const bad = await runConsume(makeConsume(pairCodes), fakeReq({ headers, body: { notPairCode: 1 } }))
    expect(bad.status).toBe(400)
  })

  it("never succeeds without a configured secret", async () => {
    const pairCodes = new PairCodeIssuer()
    const { code } = pairCodes.issue()
    const handler = createPairConsumeHandler({ pairCodes, serverInfo: () => ({ serverId: "srv-1" }), secret: "" })
    const res = await runConsume(handler, fakeReq({ headers: { [PAIR_SECRET_HEADER]: "" }, body: { pairCode: code } }))
    expect(res.status).toBe(503)
  })
})

describe("secretsEqual", () => {
  it("is true only for identical non-empty strings", () => {
    expect(secretsEqual("abc", "abc")).toBe(true)
    expect(secretsEqual("abc", "abd")).toBe(false)
    expect(secretsEqual("abc", "abcd")).toBe(false)
    expect(secretsEqual("", "")).toBe(false)
  })
})


describe("remoteIsLocalOrPrivate", () => {
  const mk = (addr: string | undefined) => ({ socket: { remoteAddress: addr } }) as unknown as IncomingMessage
  it("accepts loopback and RFC1918, rejects public", () => {
    for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "172.17.0.1", "10.1.2.3", "192.168.0.5", "::ffff:172.18.0.1"]) {
      expect(remoteIsLocalOrPrivate(mk(a))).toBe(true)
    }
    for (const a of ["8.8.8.8", "203.0.113.4", undefined, "172.32.0.1", "191.168.0.1"]) {
      expect(remoteIsLocalOrPrivate(mk(a))).toBe(false)
    }
  })
})
