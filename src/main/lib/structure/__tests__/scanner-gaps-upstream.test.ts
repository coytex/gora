import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEVICE_PROCEDURE_AREAS } from "../../../../shared/device-role-map"
import { upstreamExamplePayloadSchema, upstreamPayloadSchema } from "../../../../shared/structure-gaps"
import { vendorEndpoint } from "../../vendor-config"
import { saveReported } from "../kv-store"
import { listScannerGaps, loadGapsState, syncProjectScannerGaps } from "../scanner-gaps"
import { buildAnonymousPayload, buildExamplePayload, getInstallId, getUpstreamView, isUpstreamEnabled, pendingPatterns, sendPendingScannerGaps, sendScannerGapExample, setUpstreamEnabled } from "../scanner-gaps-upstream"
import { memoryKv } from "./memory-kv"

let root: string
let kv: ReturnType<typeof memoryKv>
const SECRET_NAME = "TopSecretCustomerEndpointName"
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gaps-up-"))
  kv = memoryKv()
  mkdirSync(join(root, "src"))
  writeFileSync(join(root, "requirements.txt"), "flask\n")
  writeFileSync(join(root, "src", "secret_customer_module.py"), '@acme_bp.route("/api/very/private/path", methods=["GET"])  # password=hunter2\n')
  saveReported("p1", { v: 1, updatedAt: 1, items: [{ key: "GET /api/very/private/path", kind: "endpoint", name: SECRET_NAME, evidence: [{ file: "src/secret_customer_module.py", line: 1 }], confidence: "likely", origin: "agent" }] }, kv)
  syncProjectScannerGaps({ projectId: "p1", projectName: "AcmeCustomerProject", roots: [root], now: 10 }, kv)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const env = (url?: string): NodeJS.ProcessEnv => (url ? { GORA_VENDOR_URL: url } : {})

describe("anonymous payload", () => {
  it("holds only id, kind, language, stacks, signature and counts", () => {
    const payload = buildAnonymousPayload(loadGapsState(kv).patterns, getInstallId(kv), "1.2.3")
    expect(upstreamPayloadSchema.safeParse(payload).success).toBe(true)
    expect(Object.keys(payload).sort()).toEqual(["appVersion", "installId", "patterns"])
    expect(Object.keys(payload.patterns[0]!).sort()).toEqual(["count", "id", "kind", "language", "projects", "signature            ".trim(), "stacks"].sort())
    const wire = JSON.stringify(payload)
    for (const leak of ["secret_customer_module", "src/", "very/private", "acme", "AcmeCustomerProject", SECRET_NAME, "hunter2", "GET /api", "p1", "root"]) expect(wire, leak).not.toContain(leak)
    expect(payload.patterns[0]).toMatchObject({ kind: "endpoint", language: "python", stacks: ["flask"], signature: '@<var>.route("…", methods=["…"])', count: 1, projects: 1 })
  })

  it("example payload: masked snippet and the file base name only", () => {
    const p = loadGapsState(kv).patterns[0]!
    const ex = buildExamplePayload(p, 0, getInstallId(kv), "1.2.3")!
    expect(upstreamExamplePayloadSchema.safeParse(ex).success).toBe(true)
    expect(ex.example).toEqual({ snippet: expect.not.stringContaining("hunter2"), file: "secret_customer_module.py" })
    const wire = JSON.stringify(ex)
    for (const leak of ["src/", "AcmeCustomerProject", SECRET_NAME, "hunter2", "p1\""]) expect(wire, leak).not.toContain(leak)
    expect(buildExamplePayload(p, 3, "x", "1")).toBeNull()
  })
})

describe("settings", () => {
  it("is on by default, toggles, and has a stable random install id", () => {
    expect(isUpstreamEnabled(kv)).toBe(true)
    setUpstreamEnabled(false, kv)
    expect(isUpstreamEnabled(kv)).toBe(false)
    const id = getInstallId(kv)
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(getInstallId(kv)).toBe(id)
  })
  it("vendor url: empty by default, env overrides, plain http only on loopback", () => {
    expect(vendorEndpoint({})).toBeNull()
    expect(vendorEndpoint({ GORA_VENDOR_URL: "https://vendor.example/" })).toBe("https://vendor.example")
    expect(vendorEndpoint({ GORA_VENDOR_URL: "http://vendor.example" })).toBeNull()
    expect(vendorEndpoint({ GORA_VENDOR_URL: "http://localhost:8080" })).toBe("http://localhost:8080")
  })
  it("role map: reads in projects/settings, upstream settings and example sending are owner-only writes", () => {
    expect(DEVICE_PROCEDURE_AREAS["structure.scannerGaps"]).toMatchObject({ area: "projects", access: "read" })
    expect(DEVICE_PROCEDURE_AREAS["structure.setScannerGapsUpstream"]).toMatchObject({ access: "write", ownerOnly: true })
    expect(DEVICE_PROCEDURE_AREAS["structure.sendScannerGapExample"]).toMatchObject({ access: "write", ownerOnly: true })
    expect(DEVICE_PROCEDURE_AREAS["structure.setScannerGapStatus"]).toMatchObject({ area: "projects", access: "write" })
  })
})

describe("sender", () => {
  it("is inactive without an endpoint: nothing is sent and the patterns wait", async () => {
    const fetchMock = vi.fn()
    expect(await sendPendingScannerGaps({ sqlite: kv, env: env(), fetch: fetchMock as never })).toBe("inactive")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(pendingPatterns(loadGapsState(kv).patterns)).toHaveLength(1)
    expect(getUpstreamView(kv, env())).toMatchObject({ enabled: true, endpoint: null, pending: 1, lastSentAt: null, lastError: null })
  })

  it("does nothing while switched off", async () => {
    setUpstreamEnabled(false, kv)
    const fetchMock = vi.fn()
    expect(await sendPendingScannerGaps({ sqlite: kv, env: env("https://v.example"), fetch: fetchMock as never })).toBe("disabled")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("posts new or changed patterns once, then goes idle", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    const deps = { sqlite: kv, env: env("https://v.example"), fetch: fetchMock as never, now: () => 100, appVersion: "9.9.9" }
    expect(await sendPendingScannerGaps(deps)).toBe("sent")
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe("https://v.example/v1/scanner-gaps")
    expect(JSON.parse(init.body).appVersion).toBe("9.9.9")
    expect(listScannerGaps({}, kv).gaps[0]).toMatchObject({ sentAt: 100 })
    expect(getUpstreamView(kv, deps.env)).toMatchObject({ lastSentAt: 100, pending: 0 })
    expect(await sendPendingScannerGaps(deps)).toBe("idle")
    // a changed count is pending again
    const state = loadGapsState(kv)
    state.patterns[0]!.count = 3
    kv.data.set("structure.scannerGaps.v1", JSON.stringify(state))
    expect(await sendPendingScannerGaps(deps)).toBe("sent")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("backs off after a network error and records it", async () => {
    let t = 1000
    const fetchMock = vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"))
    const deps = { sqlite: kv, env: env("https://v.example"), fetch: fetchMock as never, now: () => t }
    expect(await sendPendingScannerGaps(deps)).toBe("error")
    expect(getUpstreamView(kv, deps.env).lastError).toContain("ECONNREFUSED")
    expect(await sendPendingScannerGaps(deps)).toBe("backoff")
    expect(fetchMock).toHaveBeenCalledTimes(1)
    t += 6 * 3600_000
    expect(await sendPendingScannerGaps(deps)).toBe("error")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("sends an example only on request, and records exampleSentAt", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    const id = loadGapsState(kv).patterns[0]!.id
    expect(await sendScannerGapExample(id, 0, { sqlite: kv, env: env(), fetch: fetchMock as never })).toEqual({ ok: false, error: "no_endpoint" })
    const deps = { sqlite: kv, env: env("https://v.example"), fetch: fetchMock as never, now: () => 77 }
    expect(await sendScannerGapExample("0000000000000000", 0, deps)).toEqual({ ok: false, error: "not_found" })
    expect(await sendScannerGapExample(id, 0, deps)).toEqual({ ok: true })
    expect(fetchMock.mock.calls[0]![0]).toBe("https://v.example/v1/scanner-gaps/example")
    expect(listScannerGaps({}, kv).gaps[0]!.exampleSentAt).toBe(77)
  })
})
