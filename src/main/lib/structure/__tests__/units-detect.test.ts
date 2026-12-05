import { describe, expect, it } from "vitest"
import { detectUnits, type DetectFs } from "../units"
import { parseYaml } from "../mini-yaml"
import { copyFixture, copyMonorepo } from "./helpers"

/** An in-memory project: file path -> text. */
function memDetectFs(files: Record<string, string>): DetectFs {
  return {
    async readText(rel) { return files[rel] ?? null },
    async listDir(rel) {
      const prefix = rel ? `${rel}/` : ""
      const names = new Map<string, boolean>()
      for (const f of Object.keys(files)) {
        if (!f.startsWith(prefix)) continue
        const rest = f.slice(prefix.length)
        const slash = rest.indexOf("/")
        names.set(slash < 0 ? rest : rest.slice(0, slash), slash >= 0)
      }
      return names.size === 0 && rel !== "" ? null : [...names].map(([name, dir]) => ({ name, dir }))
    },
  }
}

describe("mini yaml", () => {
  it("reads compose-style maps, lists, flow collections and block scalars", () => {
    const doc = parseYaml(`
# comment
services:
  api:
    build: ./services/api   # trailing
    ports:
      - "3000:3000"
      - 9229
    environment:
      - A=1
      - B=http://x:1
    depends_on: [billing, postgres]
    command: |
      node a.js
      node b.js
  billing:
    build:
      context: ./b
      dockerfile: Dockerfile
packages:
  - 'apps/*'
  - "!apps/old"
`) as Record<string, any>
    expect(doc.services.api.build).toBe("./services/api")
    expect(doc.services.api.ports).toEqual(["3000:3000", 9229])
    expect(doc.services.api.environment).toEqual(["A=1", "B=http://x:1"])
    expect(doc.services.api.depends_on).toEqual(["billing", "postgres"])
    expect(doc.services.api.command).toBe("node a.js\nnode b.js")
    expect(doc.services.billing.build).toEqual({ context: "./b", dockerfile: "Dockerfile" })
    expect(doc.packages).toEqual(["apps/*", "!apps/old"])
  })

  it("reads a list of maps", () => {
    const doc = parseYaml("ports:\n  - target: 80\n    published: 8080\n  - target: 81\n") as { ports: { target: number; published?: number }[] }
    expect(doc.ports).toEqual([{ target: 80, published: 8080 }, { target: 81 }])
  })
})

describe("detectUnits on the fixture monorepo", () => {
  it("finds the five backends, not the front-end, in a stable order", async () => {
    const d = await detectUnits(copyMonorepo())
    expect(d.units.map((u) => u.key)).toEqual(["api", "billing", "ledger", "reports", "worker"])
    expect(d.units.map((u) => u.dir)).toEqual(["services/api", "services/billing", "services/ledger", "services/reports", "services/worker"])
    expect(d.units.some((u) => u.dir === "apps/web")).toBe(false)
  })

  it("reads runtime, stacks, ports, dependsOn, source and recognition", async () => {
    const byKey = Object.fromEntries((await detectUnits(copyMonorepo())).units.map((u) => [u.key, u]))
    expect(byKey.api).toMatchObject({ runtime: "node", stacks: ["hono", "drizzle", "bullmq"], recognised: true, source: "compose", ports: [3000], dependsOn: ["billing"], name: "api" })
    expect(byKey.billing).toMatchObject({ runtime: "node", recognised: true, ports: [3001] })
    expect(byKey.reports).toMatchObject({ runtime: "python", stacks: ["fastapi"], recognised: true, ports: [8000] })
    // a Go service our extractor does not read yet
    expect(byKey.ledger).toMatchObject({ runtime: "go", stacks: ["gin"], recognised: false, ports: [8080] })
    // a compose service built from a queue library with no ports is still a backend (a worker)
    expect(byKey.worker).toMatchObject({ runtime: "node", source: "compose" })
  })

  it("keeps compose environment values and the databases a unit shares", async () => {
    const d = await detectUnits(copyMonorepo())
    const api = d.units.find((u) => u.key === "api")!
    expect(api.env.BILLING_URL).toBe("http://billing:3001")
    expect(api.dbServices).toEqual(["postgres"])
    expect(api.dbVars).toContain("DATABASE_URL")
    expect(d.composeServices.find((s) => s.name === "postgres")?.isDb).toBe(true)
    expect(d.seen).toEqual(expect.arrayContaining(["hono", "drizzle", "fastapi"]))
  })
})

describe("detectUnits: single-unit projects", () => {
  it("the shop fixture (workspace with one API and a front-end that only uses the hono client) is one unit", async () => {
    const d = await detectUnits(copyFixture())
    // its API manifest names no framework and the web app only imports the hono client: no second backend
    expect(d.units.length).toBeLessThan(2)
    expect(d.units.some((u) => u.dir === "apps/web")).toBe(false)
  })

  it("an empty project has no units", async () => {
    expect((await detectUnits("/nonexistent-structure-root")).units).toEqual([])
  })
})

describe("detectUnits: sources", () => {
  it("expands workspace globs (package.json and pnpm-workspace.yaml, with negation)", async () => {
    const fs = memDetectFs({
      "package.json": JSON.stringify({ workspaces: ["svc/*", "!svc/legacy"] }),
      "pnpm-workspace.yaml": "packages:\n  - 'tools/*'\n",
      "svc/a/package.json": JSON.stringify({ name: "a", dependencies: { express: "1" } }),
      "svc/legacy/package.json": JSON.stringify({ name: "legacy", dependencies: { express: "1" } }),
      "tools/b/package.json": JSON.stringify({ name: "b", dependencies: { fastify: "1" } }),
      "tools/c/package.json": JSON.stringify({ name: "c", dependencies: { lodash: "1" } }),
    })
    const d = await detectUnits("/x", { fs })
    expect(d.units.every((u) => u.source === "workspace")).toBe(true)
    expect(d.units.map((u) => u.dir).sort()).toEqual(["svc/a", "tools/b"])
    expect(d.libraries).toEqual(["tools/c"])
  })

  it("reads Procfile entries and a nested-manifest fallback (python, go), skipping vendor and node_modules", async () => {
    const fs = memDetectFs({
      Procfile: "web: cd apps/site && gunicorn app:app\nrelease: ./migrate\nworker: cd jobs && node worker.js\n",
      "apps/site/requirements.txt": "flask==3.0\nsqlalchemy\n",
      "jobs/package.json": JSON.stringify({ name: "jobs" }),
      "gateway/go.mod": "module x\nrequire github.com/gin-gonic/gin v1.9\n",
      "gateway/vendor/github.com/foo/package.json": "{}",
      "node_modules/pkg/package.json": JSON.stringify({ dependencies: { express: "1" } }),
    })
    const d = await detectUnits("/x", { fs })
    const by = Object.fromEntries(d.units.map((u) => [u.key, u]))
    expect(Object.keys(by).sort()).toEqual(["gateway", "jobs", "site"])
    expect(by.site).toMatchObject({ runtime: "python", source: "procfile", stacks: ["flask", "sqlalchemy"] })
    expect(by.jobs).toMatchObject({ runtime: "node", source: "procfile" })
    expect(by.gateway).toMatchObject({ runtime: "go", source: "manifest", stacks: ["gin"] })
  })

  it("a pure front-end stays a client app even when compose gives it ports; next counts only with api routes", async () => {
    const fs = memDetectFs({
      "docker-compose.yml": "services:\n  web:\n    build: ./web\n    ports: ['3000:3000']\n  site:\n    build: ./site\n    ports: ['3001:3000']\n",
      "web/package.json": JSON.stringify({ dependencies: { react: "1", vite: "1" } }),
      "site/package.json": JSON.stringify({ dependencies: { next: "1", react: "1" } }),
      "site/app/api/health/route.ts": "export {}",
    })
    const d = await detectUnits("/x", { fs })
    expect(d.units.map((u) => u.key)).toEqual(["site"])
  })

  it("the root is a unit only when it is a backend itself", async () => {
    const fs = memDetectFs({
      "package.json": JSON.stringify({ name: "@acme/core", dependencies: { express: "1" } }),
      "worker/package.json": JSON.stringify({ name: "worker", dependencies: { fastify: "1" } }),
    })
    const d = await detectUnits("/x", { fs })
    expect(d.units.map((u) => [u.key, u.source, u.dir])).toEqual([["core", "root", ""], ["worker", "manifest", "worker"]])
  })
})
