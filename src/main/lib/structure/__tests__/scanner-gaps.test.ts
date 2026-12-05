import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { CodeItem } from "../../../../shared/structure"
import { saveReported, saveSnapshot } from "../kv-store"
import {
  buildGapReport, detectStacks, languageOf, listScannerGaps, maskSecrets, normalizeSignature, patternId, setScannerGapStatus, stripSignature, syncProjectScannerGaps, toView,
  loadGapsState,
} from "../scanner-gaps"
import { memoryKv } from "./memory-kv"

describe("normalizeSignature", () => {
  it("turns strings, numbers and the receiver into placeholders", () => {
    expect(normalizeSignature('@admin_bp.route("/api/x", methods=["GET"])')).toBe('@<var>.route("…", methods=["…"])')
    expect(normalizeSignature("  router.get('/users/:id',   handler, 30)  ")).toBe('<var>.get("…", handler, 0)')
    expect(normalizeSignature("r.HandleFunc(`/a/b`, h).Methods(\"GET\")")).toBe('<var>.HandleFunc("…", h).Methods("…")')
  })
  it("is stable under a second pass and carries no literal", () => {
    const once = normalizeSignature('app.post("/x/y", token="abcdefabcdefabcdefabcdefabcdef12345", 42)')
    expect(stripSignature(once)).toBe(once)
    expect(once).not.toMatch(/abcdef|\/x\/y|42/)
  })
  it("gives the same id for lines that differ only in literals", () => {
    const a = normalizeSignature('@app.route("/a", methods=["GET"])')
    const b = normalizeSignature("@blueprint.route('/b/c', methods=['POST'])")
    expect(a).toBe(b)
    expect(patternId("python", "endpoint", a)).toBe(patternId("python", "endpoint", b))
    expect(patternId("python", "endpoint", a)).not.toBe(patternId("go", "endpoint", a))
  })
})

describe("maskSecrets", () => {
  it("masks credentials in URLs, JWTs, key=value pairs and long tokens", () => {
    expect(maskSecrets("postgres://admin:hunter2@db:5432/x")).toBe("postgres://***@db:5432/x")
    expect(maskSecrets("auth = eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF_ghi")).not.toMatch(/eyJ/)
    expect(maskSecrets('connect(password="hunter2", host="h")')).toBe('connect(password=***, host="h")')
    expect(maskSecrets("api_key: 'sk-live-123'")).toBe("api_key: ***")
    expect(maskSecrets("x = 'dGhpcyBpcyBhIHZlcnkgbG9uZyBiYXNlNjQgdG9rZW4xMjM0NTY3'")).toContain("***")
    expect(maskSecrets("deadbeefdeadbeefdeadbeefdeadbeef00")).toBe("***")
  })
  it("leaves ordinary code alone", () => {
    const line = '@app.route("/api/orders", methods=["GET"])'
    expect(maskSecrets(line)).toBe(line)
    expect(maskSecrets("const veryLongButPlainIdentifierNameWithoutDigits = 1")).toContain("veryLongButPlainIdentifierNameWithoutDigits")
  })
})

describe("languageOf", () => {
  it("maps the extension", () => {
    expect(languageOf("a/b.py")).toBe("python")
    expect(languageOf("x.tsx")).toBe("typescript")
    expect(languageOf("Makefile")).toBe("other")
  })
})

let root: string
let kv: ReturnType<typeof memoryKv>
const P = "proj1"
const item = (key: string, kind: CodeItem["kind"], file: string, line: number, name = key): CodeItem => ({ key, kind, name, evidence: [{ file, line }], confidence: "likely", origin: "agent" })
const sync = (now = 1000, projectId = P) => syncProjectScannerGaps({ projectId, projectName: "Shop", roots: [root], now }, kv)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gaps-"))
  kv = memoryKv()
  mkdirSync(join(root, "api"), { recursive: true })
  writeFileSync(join(root, "requirements.txt"), "Flask==3.0\nSQLAlchemy>=2\n")
  writeFileSync(join(root, "api", "views.py"), [
    "from flask import Blueprint",
    'admin_bp = Blueprint("admin", __name__)',
    '@admin_bp.route("/api/x", methods=["GET"])',
    "def x(): pass",
    "@shop_bp.route('/api/y/<int:id>', methods=['POST'])",
    "def y(): pass",
    'DB = "postgres://root:s3cret@db/app"  # password=hunter2',
  ].join("\n"))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("detectStacks", () => {
  it("reads frameworks from the nearest manifest", () => {
    expect(detectStacks(root, "api/views.py")).toEqual(["flask", "sqlalchemy"])
    mkdirSync(join(root, "web"))
    writeFileSync(join(root, "web", "package.json"), JSON.stringify({ dependencies: { express: "4", "@nestjs/core": "10" }, devDependencies: { "drizzle-orm": "1" } }))
    expect(detectStacks(root, "web/a.js")).toEqual(["drizzle", "express", "nest"])
    expect(detectStacks(root, "../outside/a.js")).toEqual([])
  })
})

describe("grouping and auto-close", () => {
  it("groups items with the same shape into one pattern with examples", () => {
    saveReported(P, { v: 1, updatedAt: 1, items: [item("GET /api/x", "endpoint", "api/views.py", 3), item("POST /api/y/{id}", "endpoint", "api/views.py", 5)] }, kv)
    sync()
    const { gaps, open } = listScannerGaps({}, kv)
    expect(open).toBe(1)
    expect(gaps).toHaveLength(1)
    const g = gaps[0]!
    expect(g).toMatchObject({ kind: "endpoint", language: "python", stacks: ["flask", "sqlalchemy"], count: 2, projects: 1, status: "open", sentAt: null, exampleSentAt: null })
    expect(g.signature).toBe('@<var>.route("…", methods=["…"])')
    expect(g.examples.map((e) => [e.file, e.line, e.key, e.projectName])).toEqual([["api/views.py", 3, "GET /api/x", "Shop"], ["api/views.py", 5, "POST /api/y/{id}", "Shop"]])
    expect(g.examples[0]!.snippet).toBe('@admin_bp.route("/api/x", methods=["GET"])')
    // syncing again does not double count
    sync(2000)
    expect(listScannerGaps({}, kv).gaps[0]!.count).toBe(2)
  })

  it("masks secrets in the stored snippet", () => {
    saveReported(P, { v: 1, updatedAt: 1, items: [item("svc:db", "service", "api/views.py", 7)] }, kv)
    sync()
    const snippet = listScannerGaps({}, kv).gaps[0]!.examples[0]!.snippet
    expect(snippet).not.toMatch(/s3cret|hunter2/)
  })

  it("drops the example when a scan finds the item, and closes a pattern left without examples", () => {
    saveReported(P, { v: 1, updatedAt: 1, items: [item("GET /api/x", "endpoint", "api/views.py", 3), item("POST /api/y/{id}", "endpoint", "api/views.py", 5)] }, kv)
    sync()
    // the scanner finds the first item: it is in the snapshot now
    saveSnapshot(P, { v: 1, source: "main", root, extractedAt: 5, durationMs: 1, filesScanned: 1, stacks: [], truncated: false, warnings: [], items: [{ ...item("GET /api/x", "endpoint", "api/views.py", 3), confidence: "exact", origin: "extractor" }] }, kv)
    sync(3000)
    let g = listScannerGaps({}, kv).gaps[0]!
    expect(g.status).toBe("open")
    expect(g.examples.map((e) => e.key)).toEqual(["POST /api/y/{id}"])
    expect(g.count).toBe(2)
    // and the second one
    saveReported(P, { v: 1, updatedAt: 6, items: [] }, kv)
    sync(4000)
    g = listScannerGaps({}, kv).gaps[0]!
    expect(g).toMatchObject({ status: "fixed", examples: [], count: 2 })
    expect(listScannerGaps({}, kv).open).toBe(0)
    // a new gap of the same shape reopens it
    saveReported(P, { v: 1, updatedAt: 7, items: [item("POST /api/y/{id}", "endpoint", "api/views.py", 5)] }, kv)
    sync(5000)
    expect(listScannerGaps({}, kv).gaps[0]).toMatchObject({ status: "open", count: 2 })
  })

  it("keeps ignored patterns ignored and filters by project", () => {
    saveReported(P, { v: 1, updatedAt: 1, items: [item("GET /api/x", "endpoint", "api/views.py", 3)] }, kv)
    sync()
    const id = listScannerGaps({}, kv).gaps[0]!.id
    expect(setScannerGapStatus(id, "ignored", kv)).toBe(true)
    sync(2000)
    expect(listScannerGaps({}, kv).gaps[0]!.status).toBe("ignored")
    expect(listScannerGaps({ projectId: P }, kv).gaps).toHaveLength(1)
    expect(listScannerGaps({ projectId: "other" }, kv).gaps).toHaveLength(0)
    expect(setScannerGapStatus("0000000000000000", "open", kv)).toBe(false)
  })

  it("skips items whose line cannot be read and bounds the tracker to 500 patterns", () => {
    saveReported(P, { v: 1, updatedAt: 1, items: [item("a", "endpoint", "missing.py", 3), item("b", "endpoint", "api/views.py", 999), item("c", "endpoint", "../../etc/passwd", 1)] }, kv)
    sync()
    expect(loadGapsState(kv).patterns).toHaveLength(0)
    const state = loadGapsState(kv)
    for (let i = 0; i < 520; i++) state.patterns.push({ id: String(i).padStart(16, "0"), kind: "table", language: "sql", stacks: [], signature: `s${i}`, count: 1, projects: 1, projectIds: [], seen: [], firstSeen: i, lastSeen: i, status: i % 2 ? "fixed" : "open", examples: [] })
    kv.data.set("structure.scannerGaps.v1", JSON.stringify(state))
    saveReported(P, { v: 1, updatedAt: 1, items: [item("GET /api/x", "endpoint", "api/views.py", 3)] }, kv)
    sync(9999)
    const after = loadGapsState(kv).patterns
    expect(after.length).toBe(500)
    expect(after.some((p) => p.signature.startsWith("@<var>"))).toBe(true)
  })

  it("writes a bug report with the pattern, frameworks, counts and examples", () => {
    saveReported(P, { v: 1, updatedAt: 1, items: [item("GET /api/x", "endpoint", "api/views.py", 3)] }, kv)
    sync()
    const md = buildGapReport(listScannerGaps({}, kv).gaps[0]!)
    expect(md).toContain('@<var>.route("…", methods=["…"])')
    expect(md).toContain("flask, sqlalchemy")
    expect(md).toContain("api/views.py:3")
    expect(md).toContain("What the scanner should learn")
    expect(toView(loadGapsState(kv).patterns[0]!).installs).toBeUndefined()
  })
})
