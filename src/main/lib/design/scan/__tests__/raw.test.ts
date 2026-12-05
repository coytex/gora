import { describe, expect, it } from "vitest"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createScanContext } from "../context"
import { scanRawValues } from "../raw"
import { fixtureContext } from "./fixtures"
import { expectGolden } from "./golden"

const byFile = (raw: { file: string }[], file: string) => raw.find((r) => r.file === file)

describe("scanRawValues", () => {
  it("next-app", async () => {
    const { raw } = scanRawValues(await fixtureContext("next-app"))
    expectGolden("raw-next-app", raw)
    // .banner: background #ff3366, padding 13px 22px, font-size 15px; the 1px border is a hairline
    expect(byFile(raw, "app/globals.css")).toMatchObject({ colors: 1, spacing: 2, sizes: 1 })
    expect(byFile(raw, "app/page.tsx")).toMatchObject({ colors: 1, spacing: 1, sizes: 1 })
    expect(byFile(raw, "components/orders/order-table.tsx")).toMatchObject({ colors: 1, spacing: 0, sizes: 0 })
    expect(byFile(raw, "app/orders/[id]/page.tsx")).toMatchObject({ colors: 0, spacing: 1, sizes: 0 })
  })

  it("next-pages", async () => {
    const { raw } = scanRawValues(await fixtureContext("next-pages"))
    expectGolden("raw-next-pages", raw)
    expect(byFile(raw, "styles/globals.css")).toMatchObject({ colors: 1, spacing: 1, sizes: 0 })
    expect(byFile(raw, "tailwind.config.js")).toBeUndefined()
  })

  it("vite-rr", async () => {
    const { raw } = scanRawValues(await fixtureContext("vite-rr"))
    expectGolden("raw-vite-rr", raw)
    expect(byFile(raw, "src/index.css")).toMatchObject({ colors: 1, spacing: 1, sizes: 0 })
    expect(byFile(raw, "src/components/layout/sidebar.tsx")).toMatchObject({ colors: 1, sizes: 1, spacing: 0 })
  })

  it("monorepo: tokens are not raw", async () => {
    const { raw } = scanRawValues(await fixtureContext("monorepo"))
    expectGolden("raw-monorepo", raw)
    expect(byFile(raw, "apps/web/src/app/billing/[invoiceId]/page.tsx")).toMatchObject({ colors: 1 })
    expect(byFile(raw, "packages/ui/src/tokens.css")).toBeUndefined()
    expect(byFile(raw, "apps/web/src/app/globals.css")).toBeUndefined()
  })

  it("never counts token declarations, but counts other rules in the same file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "raw-extra-"))
    try {
      mkdirSync(join(dir, "src"), { recursive: true })
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", dependencies: { next: "15.0.0", react: "19.0.0" } }))
      writeFileSync(join(dir, "src/a.css"), [
        ":root { --a: #111111; --gap: 12px; }",
        ".dark { --a: #eeeeee; }",
        "@theme { --color-x: #123456; --radius-x: 9px; }",
        "[data-theme=\"dark\"] { --b: #222222; }",
        ".box { color: #abc; margin-top: 7px; width: 300px; outline: 1px solid red; }",
        "",
      ].join("\n"))
      writeFileSync(join(dir, "src/tokens.ts"), "export const c = { a: <div style={{ color: '#fff' }} /> }\n")
      writeFileSync(join(dir, "src/b.tsx"), [
        "export function B() {",
        "  return <svg fill=\"#fff\" stroke=\"#12\"><a href=\"#abc\" /><p style={{ lineHeight: 1.5, zIndex: 3, margin: 0, fontSize: 18, top: -4, borderWidth: 1 }}",
        "    className={`w-[300px] hover:bg-[#ff0000] rounded-[7px] border-[rgb(0,0,0)] gap-[10px] text-[13px] h-[2px] p-[var(--x)]`} /></svg>",
        "}",
        "",
      ].join("\n"))
      const ctx = await createScanContext(dir)
      const { raw } = scanRawValues(ctx)
      // css: #abc colour; margin-top spacing; width size; the 1px outline is a hairline, red in outline counts as a named colour
      expect(byFile(raw, "src/a.css")).toMatchObject({ colors: 2, spacing: 1, sizes: 1, lines: [5] })
      expect(byFile(raw, "src/tokens.ts")).toBeUndefined()
      // tsx colours: fill, bg-[#ff0000], border-[rgb()] = 3; sizes: fontSize 18, w, rounded, text, h = 5; spacing: top -4, gap-[10px] = 2
      // (stroke="#12" is not a hex colour, href="#abc" is not a colour attribute, lineHeight/zIndex/margin 0/borderWidth 1 never count)
      expect(byFile(raw, "src/b.tsx")).toMatchObject({ colors: 3, sizes: 5, spacing: 2 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
