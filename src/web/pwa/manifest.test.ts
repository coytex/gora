import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ICON_FILES, THEME_COLORS, buildManifest, normalizeBase } from "./manifest"
import { htmlTags } from "./plugin"

const ICONS = join(__dirname, "icons")

function pngSize(file: string): { width: number; height: number } {
  const buffer = readFileSync(file)
  expect(buffer.subarray(1, 4).toString()).toBe("PNG")
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

describe("web manifest", () => {
  for (const base of ["/", "/app/", "app"]) {
    it(`is installable for base ${base}`, () => {
      const manifest = buildManifest(base)
      const root = normalizeBase(base)
      expect(manifest.name).toBe("Gora")
      expect(manifest.display).toBe("standalone")
      expect(manifest.lang).toBe("ru")
      expect(manifest.start_url).toBe(root)
      expect(manifest.scope).toBe(root)
      expect(manifest.start_url.startsWith(manifest.scope)).toBe(true)
      expect(manifest.id).toBe(root)
      expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/)
      expect(manifest.theme_color).toBe(THEME_COLORS.dark)
      expect(manifest.prefer_related_applications).toBe(false)
    })
  }

  it("has 192 and 512 icons plus a maskable one, all inside the scope, with the sizes they claim", () => {
    const manifest = buildManifest("/app/")
    const purposes = manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`)
    expect(purposes).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]))
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith("/app/icons/")).toBe(true)
      const file = join(ICONS, icon.src.replace("/app/icons/", ""))
      expect(existsSync(file), file).toBe(true)
      const [w, h] = icon.sizes.split("x").map(Number)
      expect(pngSize(file)).toEqual({ width: w, height: h })
    }
  })

  it("ships every icon file and the apple-touch-icon is 180x180", () => {
    for (const file of ICON_FILES) expect(existsSync(join(ICONS, file)), file).toBe(true)
    expect(pngSize(join(ICONS, "apple-touch-icon.png"))).toEqual({ width: 180, height: 180 })
  })

  it("html tags link the manifest and icons under the base and set both theme colours", () => {
    const tags = htmlTags("/app/")
    expect(tags).toContain('href="/app/manifest.webmanifest"')
    expect(tags).toContain('href="/app/icons/apple-touch-icon.png"')
    expect(tags).toContain(`content="${THEME_COLORS.dark}" media="(prefers-color-scheme: dark)"`)
    expect(tags).toContain(`content="${THEME_COLORS.light}" media="(prefers-color-scheme: light)"`)
    expect(tags).toContain('name="apple-mobile-web-app-capable"')
  })
})
