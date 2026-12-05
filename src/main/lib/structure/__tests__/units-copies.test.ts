import { describe, expect, it } from "vitest"
import { detectUnits, type DetectFs } from "../units"
import { shareBudget, shareItems } from "../extract/project"
import { pickerRows } from "../../../../renderer/features/structure/structure-units-model"
import type { UnitView } from "../../../../shared/structure"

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
const manifest = (name: string) => JSON.stringify({ name, dependencies: { fastify: "4" } })
const srcs = (dir: string, n: number, shift = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/src/m${i + shift}.ts`, "export {}"]))

describe("copies are not services", () => {
  it("keeps the folder with its own .git and lists the snapshot copies of the same package", async () => {
    const d = await detectUnits("/p", {
      fs: memDetectFs({
        "crm/package.json": manifest("acme-crm"), "crm/.git/HEAD": "ref", ...srcs("crm", 20),
        "audits/2026-09-15/profile/candidate/package.json": manifest("acme-crm"), ...srcs("audits/2026-09-15/profile/candidate", 18),
        "audits/2026-09-16/other/crm-candidate/package.json": manifest("acme-crm"), ...srcs("audits/2026-09-16/other/crm-candidate", 20),
        "billing/package.json": manifest("acme-billing"), ...srcs("billing", 6, 100),
      }),
    })
    expect(d.units.map((u) => u.dir).sort()).toEqual(["billing", "crm"])
    expect(d.copies).toEqual([
      { name: "acme-crm", dir: "audits/2026-09-15/profile/candidate", of: "crm" },
      { name: "acme-crm", dir: "audits/2026-09-16/other/crm-candidate", of: "crm" },
    ])
    expect(d.units.find((u) => u.dir === "crm")?.size).toBe(20)
    // shared libraries are never read from a copy
    expect(d.libraries.some((l) => l.startsWith("audits"))).toBe(false)
  })

  it("a folder with a built dist only (no source) and the same package name is a copy", async () => {
    const d = await detectUnits("/p", {
      fs: memDetectFs({
        "api/package.json": manifest("acme-api"), ...srcs("api", 10),
        "audits/x/live-baseline/package.json": manifest("acme-api"), "audits/x/live-baseline/dist/server.js": "x",
        "worker/package.json": manifest("acme-worker"), ...srcs("worker", 4, 50),
      }),
    })
    expect(d.units.map((u) => u.dir).sort()).toEqual(["api", "worker"])
    expect(d.copies?.map((c) => c.dir)).toEqual(["audits/x/live-baseline"])
  })

  it("two different services that share a generic name stay two services", async () => {
    const d = await detectUnits("/p", {
      fs: memDetectFs({
        "a/package.json": manifest("backend"), ...srcs("a", 10, 0),
        "b/package.json": manifest("backend"), ...srcs("b", 10, 500),
      }),
    })
    expect(d.units.map((u) => u.dir).sort()).toEqual(["a", "b"])
    expect(d.copies).toBeUndefined()
  })

  it("near-identical trees are copies even under different package names", async () => {
    const d = await detectUnits("/p", {
      fs: memDetectFs({
        "svc/package.json": manifest("one"), ...srcs("svc", 12),
        "svc-backup/package.json": manifest("two"), ...srcs("svc-backup", 12),
        "other/package.json": manifest("three"), ...srcs("other", 3, 70),
      }),
    })
    expect(d.units.map((u) => u.dir).sort()).toEqual(["other", "svc"])
    expect(d.copies?.map((c) => c.dir)).toEqual(["svc-backup"])
  })
})

describe("file budget by size", () => {
  it("gives every unit what it needs when the total allows, and splits by size past it", () => {
    const small = shareBudget([400, 20, 300], 3000)
    expect(small.files).toEqual([510, 150, 390])
    const big = shareBudget([4000, 1000], 3000)
    expect(big.files).toEqual([2400, 600])
    expect(big.weights[0]! + big.weights[1]!).toBeCloseTo(1)
    expect(shareBudget([0, 0], 3000).files).toEqual([1500, 1500])
  })
})

describe("item cap by need", () => {
  it("lets a big service keep what the small ones leave unused, and splits by weight only when the total is too small", () => {
    // 1000 + 60 + 70 fit in 4000: nobody is cut, however small the weight of the big one is
    expect(shareItems([1000, 60, 70], [0.25, 0.4, 0.35], 4000)).toEqual([1000, 60, 70])
    // 5000 + 100 do not fit: the small one keeps all it has, the big one gets the rest
    expect(shareItems([5000, 100], [0.5, 0.5], 4000)).toEqual([3900, 100])
    // two big ones past the total split it by weight
    expect(shareItems([5000, 5000], [0.75, 0.25], 4000)).toEqual([3000, 1000])
  })
})

describe("services picker rows", () => {
  const unit = (key: string, name: string, dir: string, endpoints: number, extra: Partial<UnitView> = {}): UnitView => ({
    key, name, dir, runtime: "node", stacks: [], recognised: true, source: "manifest", counts: { endpoints, tables: 0, queues: 0, external: 0 }, links: [], ...extra,
  })
  it("sorts by size, puts unread and planned last, tells equal names apart by folder", () => {
    const rows = pickerRows([
      unit("a", "backend", "a", 3), unit("b", "crm", "crm", 40), unit("c", "backend", "tank/backend", 90),
      unit("d", "ghost", "", 0, { recognised: false }), unit("e", "plan", "", 0, { source: "plan" }),
    ])
    expect(rows.map((r) => r.label)).toEqual(["crm", "backend · tank/backend", "backend · a", "ghost", "plan"].map((l) => l).sort((x, y) => rows.map((r) => r.label).indexOf(x) - rows.map((r) => r.label).indexOf(y)))
    expect(rows.map((r) => r.unit.key)).toEqual(["c", "b", "a", "d", "e"])
    expect(new Set(rows.map((r) => r.label)).size).toBe(5)
  })
})

describe("copies need the same code, not only the same file names", () => {
  it("two services with an identical layout but different code stay two services", async () => {
    const code = (tag: string) => Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`src/m${i}.ts`, `export const ${tag}${i} = () => "${tag} service module number ${i}, with its own logic"`]))
    const withDir = (dir: string, tag: string) => Object.fromEntries(Object.entries(code(tag)).map(([k, v]) => [`${dir}/${k}`, v]))
    const d = await detectUnits("/p", {
      fs: memDetectFs({
        "a/package.json": manifest("backend"), ...withDir("a", "alpha"),
        "b/package.json": manifest("backend"), ...withDir("b", "beta"),
      }),
    })
    expect(d.units.map((u) => u.dir).sort()).toEqual(["a", "b"])
    expect(d.copies).toBeUndefined()
  })
})

describe("a unit reads only the shared libraries it names", () => {
  it("lists a library a unit depends on by name or path, and not a sibling package of another service", async () => {
    const d = await detectUnits("/p", {
      fs: memDetectFs({
        "api/package.json": JSON.stringify({ name: "api", dependencies: { fastify: "4", "@acme/shared": "workspace:*" } }), ...srcs("api", 5),
        "billing/package.json": JSON.stringify({ name: "billing", dependencies: { fastify: "4", dbkit: "file:../libs/dbkit" } }), ...srcs("billing", 5, 40),
        "worker/package.json": manifest("worker"), ...srcs("worker", 5, 80),
        "packages/shared/package.json": JSON.stringify({ name: "@acme/shared" }), ...srcs("packages/shared", 3, 120),
        "libs/dbkit/package.json": JSON.stringify({ name: "dbkit" }), ...srcs("libs/dbkit", 3, 140),
        "tools/other/package.json": JSON.stringify({ name: "other-core" }), ...srcs("tools/other", 3, 160),
      }),
    })
    const libsOf = (dir: string) => d.units.find((u) => u.dir === dir)?.libs
    expect(libsOf("api")).toEqual(["packages/shared"])
    expect(libsOf("billing")).toEqual(["libs/dbkit"])
    expect(libsOf("worker")).toEqual([])
    expect(d.libraries).toContain("tools/other")
  })
})
