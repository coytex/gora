import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { missingNodeInstall } from "../detect"

describe("missingNodeInstall: a launcher's fresh copy installs first", () => {
  const base = mkdtempSync(join(tmpdir(), "gora-install-"))
  afterAll(() => rmSync(base, { recursive: true, force: true }))
  const folder = (name: string, files: Record<string, string>, nodeModules = false) => {
    const dir = join(base, name)
    mkdirSync(dir)
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
    if (nodeModules) mkdirSync(join(dir, "node_modules"))
    return dir
  }

  it("pnpm, yarn and npm by their lockfile", async () => {
    expect(await missingNodeInstall(folder("pnpm", { "package.json": "{}", "pnpm-lock.yaml": "" }))).toEqual(["pnpm", "install"])
    expect(await missingNodeInstall(folder("yarn", { "package.json": "{}", "yarn.lock": "" }))).toEqual(["yarn", "install"])
    expect(await missingNodeInstall(folder("npm", { "package.json": "{}", "package-lock.json": "{}" }))).toEqual(["npm", "install", "--no-audit", "--no-fund"])
  })

  it("nothing when the dependencies are there, without a lockfile, or without package.json", async () => {
    expect(await missingNodeInstall(folder("ready", { "package.json": "{}", "pnpm-lock.yaml": "" }, true))).toBeNull()
    expect(await missingNodeInstall(folder("nolock", { "package.json": "{}" }))).toBeNull()
    expect(await missingNodeInstall(folder("python", { "requirements.txt": "flask" }))).toBeNull()
  })
})

describe("clearDevServerCaches: Vite's pre-bundled dependencies go after the dependencies changed", () => {
  it("removes node_modules/.vite of the project and its packages, nothing else", async () => {
    const { clearDevServerCaches } = await import("../process")
    const { existsSync } = await import("node:fs")
    const root = mkdtempSync(join(tmpdir(), "gora-vite-"))
    try {
      for (const dir of ["node_modules/.vite/deps", "apps/web/node_modules/.vite/deps", "apps/web/node_modules/react", "apps/web/src"]) mkdirSync(join(root, dir), { recursive: true })
      await clearDevServerCaches(root)
      expect(existsSync(join(root, "node_modules/.vite"))).toBe(false)
      expect(existsSync(join(root, "apps/web/node_modules/.vite"))).toBe(false)
      expect(existsSync(join(root, "apps/web/node_modules/react"))).toBe(true)
      expect(existsSync(join(root, "apps/web/src"))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
