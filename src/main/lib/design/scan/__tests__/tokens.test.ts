import { describe, expect, it } from "vitest"
import { extractTokens } from "../tokens"
import { expectGolden } from "./golden"
import { fixtureContext } from "./fixtures"

const run = async (name: string) => extractTokens(await fixtureContext(name)).tokens
const by = (tokens: Awaited<ReturnType<typeof run>>, name: string) => tokens.find((t) => t.name === name)

describe("extractTokens goldens", () => {
  for (const name of ["next-app", "next-pages", "vite-rr", "monorepo"]) {
    it(`reads the tokens of ${name}`, async () => {
      expectGolden(`tokens-${name}`, await run(name))
    })
  }
})

describe("extractTokens behaviour", () => {
  it("merges scopes and picks kinds on next-app", async () => {
    const t = await run("next-app")
    expect(by(t, "--background")!.values).toEqual({ default: "#ffffff", dark: "#0b0b0c" })
    expect(by(t, "--muted")!.values).toEqual({ dark: "#2a2a2e" })
    expect(by(t, "--color-brand")!.kind).toBe("color")
    expect(by(t, "--radius-md")!.kind).toBe("radius")
    expect(by(t, "--font-sans")!.kind).toBe("font")
    expect(by(t, "--spacing-gutter")!.kind).toBe("space")
  })

  it("reads shadcn triplets, aliases, light scopes, .dark:root and long values", async () => {
    const t = await run("tokens-extra")
    expect(by(t, "--primary")).toMatchObject({ values: { default: "222.2 47.4% 11.2%" }, kind: "color" })
    expect(by(t, "--background")!.values).toEqual({ default: "0 0% 100%", dark: "222.2 84% 4.9%" })
    expect(by(t, "--ring")!.values.default).toBe("var(--primary)")
    expect(by(t, "--color-ring")!.values.default).toBe("var(--ring)")
    expect(by(t, "--surface")!.values).toEqual({ light: "#fefefe" })
    expect(by(t, "--paper")!.values).toEqual({ light: "#fafafa" })
    expect(by(t, "--long")!.values.default).toHaveLength(120)
    expect(by(t, "--radius")!.kind).toBe("radius")
    expect(by(t, "--font-mono")!.kind).toBe("font")
    expect(by(t, "--font-weight-bold")!.kind).toBe("other")
    expect(by(t, "--text-lg")!.kind).toBe("other")
    expect(t.some((x) => x.name.startsWith("--tw") || x.name.startsWith("--radix") || x.name === "--local")).toBe(false)
  })

  it("flattens only static Tailwind config literals", async () => {
    const t = await run("tokens-extra")
    expect(by(t, "theme.colors.primary")!.values.default).toBe("#0034ff")
    expect(by(t, "theme.colors.primary.dark")!.values.default).toBe("#0020aa")
    expect(by(t, "theme.extend.colors.brand")).toMatchObject({ kind: "color", source: { file: "tailwind.config.ts" } })
    expect(by(t, "theme.extend.fontSize.sm")!.values.default).toBe("14px")
    expect(by(t, "theme.extend.spacing.18")).toMatchObject({ kind: "space" })
    expect(t.some((x) => /fromCall|\.fn$|\.ref$/.test(x.name))).toBe(false)
  })

  it("reads the next-pages config and skips the spread", async () => {
    const t = await run("next-pages")
    expect(by(t, "theme.extend.colors.ink.500")!.values.default).toBe("#222222")
    expect(by(t, "theme.extend.fontFamily.display")!.values.default).toBe("Fraunces, serif")
    expect(t.some((x) => x.name.includes("extraColors"))).toBe(false)
  })

  it("keeps a package without an app under appId empty", async () => {
    const t = await run("monorepo")
    const ui = by(t, "--ui-ink")!
    expect(ui.values).toEqual({ default: "#101010", dark: "#f5f5f5" })
    expect(ui.id).not.toBe(by(t, "--color-admin")!.id)
  })
})
