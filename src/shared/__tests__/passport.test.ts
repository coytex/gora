import { describe, expect, it } from "vitest"
import { applyFact, emptyPassport, normalizePassport, passportGuide, passportHas, scanMadeUp, isPlausibleScan } from "../passport"

const kinds = (text: string) => scanMadeUp(text).map((item) => `${item.kind}:${item.value}`)

describe("scanMadeUp", () => {
  it("finds the contacts an agent invented in a footer", () => {
    const found = kinds(`<footer>
  <a href="tel:+79991234567">+7 (999) 123-45-67</a>
  <a href="https://instagram.com/maplebakery">Instagram</a>
  <a href="https://t.me/maplebakery">Telegram</a>
  <p>Печём с 2019 года</p>
  <p>ул. Ленина, д. 12</p>
  <a href="mailto:orders@maple.example">orders@maple.example</a>
  <span>Багет 120 ₽</span>
</footer>`)
    expect(found).toContain("phone:+7 (999) 123-45-67")
    expect(found).toContain("link:https://instagram.com/maplebakery")
    expect(found).toContain("link:https://t.me/maplebakery")
    expect(found.some((item) => item.startsWith("year:") && item.includes("2019"))).toBe(true)
    expect(found.some((item) => item.startsWith("address:") && item.includes("Ленина"))).toBe(true)
    expect(found).toContain("email:orders@maple.example")
    expect(found.some((item) => item.startsWith("price:") && item.includes("120"))).toBe(true)
  })

  it("does not take an e-mail host or a link's handle as separate facts", () => {
    const found = kinds("write to orders@maple.example or see https://instagram.com/maplebakery")
    expect(found.filter((item) => item.startsWith("handle:"))).toEqual([])
    expect(found.filter((item) => item.startsWith("link:"))).toHaveLength(1)
  })

  it("finds a bare handle and a person's name after a role", () => {
    const found = kinds("Follow @maple_bakery. Шеф-повар Иван Петров и Анна Смирнова.")
    expect(found).toContain("handle:@maple_bakery")
    expect(found.some((item) => item.startsWith("name:") && item.includes("Иван Петров"))).toBe(true)
    expect(found.some((item) => item.startsWith("name:") && item.includes("Анна Смирнова"))).toBe(true)
  })

  it("leaves code, fonts, assets and dates alone", () => {
    const text = `@media (max-width: 600px) { .a { margin: 10px 20px; color: #ff9900 } }
<link href="https://fonts.googleapis.com/css2?family=Lora" rel="stylesheet">
<script src="https://cdn.jsdelivr.net/npm/x@1.0.0/x.js"></script>
<img src="https://example.com/logo.png">
const stamp = "2024-05-12 10:00:00"
fetch("http://localhost:5173/api")`
    expect(scanMadeUp(text)).toEqual([])
  })

  it("does not take CSS colours, package scopes or at-rules for phones and handles (Catalog, 2026-11-26)", () => {
    const css = [
      "--background: oklch(0.985 0.002 247);",
      "--muted: oklch(0.21 0.012 255.4);",
      'import "@fontsource/inter/400.css";',
      "@custom-variant dark (&:is(.dark *));",
      "@theme inline { --radius: 0.5rem; }",
    ].join("\n")
    expect(scanMadeUp(css)).toEqual([])
    const real = scanMadeUp("Звоните: +7 999 123-45-67, пишите @maple_bakery")
    expect(real.map((item) => item.kind).sort()).toEqual(["handle", "phone"])
  })
  it("drops values a stored card kept from an older scan when today's rules know them as code", () => {
    expect(isPlausibleScan({ kind: "phone", value: "0.985 0.002 247" })).toBe(false)
    expect(isPlausibleScan({ kind: "handle", value: "@fontsource" })).toBe(false)
    expect(isPlausibleScan({ kind: "handle", value: "@custom" })).toBe(false)
    expect(isPlausibleScan({ kind: "phone", value: "+7 999 123-45-67" })).toBe(true)
    expect(isPlausibleScan({ kind: "handle", value: "@maple_bakery" })).toBe(true)
  })
  it("collapses the same phone written two ways", () => {
    const phones = scanMadeUp("+7 (999) 123-45-67 и 8 999 123 45 67").filter((item) => item.kind === "phone")
    expect(phones).toHaveLength(1)
  })
})

describe("the passport", () => {
  it("knows a phone by its digits and a text by its words", () => {
    const passport = { ...emptyPassport(), phone: "+7 (999) 123-45-67", links: "https://t.me/maple" }
    expect(passportHas(passport, "phone", "89991234567")).toBe(true)
    expect(passportHas(passport, "phone", "+7 495 000-00-00")).toBe(false)
    expect(passportHas(passport, "link", "https://T.me/maple")).toBe(true)
  })

  it("fills an empty field and appends a different value, never twice the same", () => {
    let passport = emptyPassport()
    passport = applyFact(passport, "phone", "+7 111", undefined, 1)
    passport = applyFact(passport, "phone", "+7 222", undefined, 2)
    expect(passport.phone).toBe("+7 111\n+7 222")
    expect(passport.updatedAt).toBe(2)
    passport = applyFact(passport, "links", "https://a.example/x")
    passport = applyFact(passport, "links", "https://a.example/x")
    passport = applyFact(passport, "links", "https://b.example/y")
    expect(passport.links).toBe("https://a.example/x\nhttps://b.example/y")
    passport = applyFact(passport, "extra", "2019", "Год")
    expect(passport.extra).toBe("Год: 2019")
  })

  it("normalizes what comes from storage", () => {
    expect(normalizePassport({ name: "Фонарь", phone: 5, junk: 1 }).name).toBe("Фонарь")
    expect(normalizePassport(null).phone).toBe("")
  })

  it("tells agents the facts and the rule, and names the tool", () => {
    const text = passportGuide({ ...emptyPassport(), name: "Пекарня «Фонарь»", phone: "+7 111" })
    expect(text).toContain("Phone: +7 111")
    expect(text).toContain("`passport`")
    expect(text).toContain("placeholder")
    expect(passportGuide(emptyPassport())).toContain("nothing is filled in yet")
    expect(passportGuide(emptyPassport(), { compact: true }).length).toBeLessThan(text.length + 200)
  })
})
