import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { expect, it } from "vitest"

const root = resolve(__dirname, "../../../../..")

// Vendored dependencies with a licence that needs a notice (EPL-2.0 and similar): each must be pinned exactly and listed.
const NOTICED = [{ name: "elkjs", licence: "EPL-2.0" }]

it("every noticed dependency is pinned exactly and has an entry in THIRD_PARTY_NOTICES.md", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const all = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies } as Record<string, string>
  const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8")
  for (const { name, licence } of NOTICED) {
    expect(all[name], `${name} pinned`).toMatch(/^\d+\.\d+\.\d+$/)
    expect(notices, name).toMatch(new RegExp(`^## ${name} ${all[name]!.replace(/\./g, "\\.")}$`, "m"))
    expect(notices, `${name} licence`).toContain(licence)
  }
})
