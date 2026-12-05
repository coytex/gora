import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, it } from "vitest"

// dockview-enterprise has its own license: it must never be pulled in (D1)
const root = resolve(__dirname, "../../../..")

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(ts|tsx|mts|cts|js|mjs|css)$/.test(name) && !name.endsWith("dockview-license.test.ts")) out.push(path)
  }
  return out
}

it("dockview is pinned exactly and the enterprise package is not a dependency", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const all = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies }
  expect(Object.keys(all).filter((n) => /dockview.*enterprise|enterprise.*dockview/i.test(n))).toEqual([])
  for (const name of ["dockview", "dockview-core", "dockview-react"]) {
    expect(all[name], name).toMatch(/^\d+\.\d+\.\d+$/)
  }
  // one version for all three, or the packages can drift apart
  expect(new Set(["dockview", "dockview-core", "dockview-react"].map((n) => all[n])).size).toBe(1)
})

it("no source file imports dockview-enterprise", () => {
  const offenders = [...walk(join(root, "src"), []), ...walk(join(root, "scripts"), [])].filter((file) =>
    /dockview-enterprise/.test(readFileSync(file, "utf8")),
  )
  expect(offenders).toEqual([])
})
