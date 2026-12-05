/**
 * Guard: renderer UI must use the shared controls in `components/ui/`
 * (Select / SearchableSelect, DatePicker / DateTimePicker / TimePicker, ColorPicker,
 * NumberInput, Checkbox / Switch / SegmentedControl, useConfirm / usePrompt)
 * instead of native browser controls and window.confirm / prompt / alert.
 *
 * Scans `features/**` and `components/**` (.tsx), excluding `components/ui/**`
 * and tests. Comments are stripped before matching.
 *
 * ALLOWLIST lists files that still contain violations while other sweeps convert
 * them. The test fails on a violation outside the allowlist AND on an allowlisted
 * file that no longer violates (so the list only shrinks).
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { describe, expect, it } from "vitest"

const RENDERER_ROOT = join(__dirname, "..")
const SCAN_ROOTS = [join(RENDERER_ROOT, "features"), join(RENDERER_ROOT, "components")]
const EXCLUDED_PREFIX = `components${sep}ui${sep}`

// being converted by the dashboard sweep — remove when clean
const ALLOWLIST: string[] = [
]

const RULES: { name: string; pattern: RegExp }[] = [
  { name: "<select", pattern: /<select\b/ },
  { name: 'type="date"', pattern: /type=["']date["']/ },
  { name: 'type="datetime-local"', pattern: /type=["']datetime-local["']/ },
  { name: 'type="time"', pattern: /type=["']time["']/ },
  { name: 'type="color"', pattern: /type=["']color["']/ },
  { name: "window.confirm(", pattern: /window\.confirm\(/ },
  { name: "window.prompt(", pattern: /window\.prompt\(/ },
  { name: "window.alert(", pattern: /window\.alert\(/ },
]

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue
      walk(path, out)
    } else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name) && !name.startsWith("._")) {
      out.push(path)
    }
  }
  return out
}

/** Removes line and block comments while leaving string/JSX text intact enough for our patterns. */
function stripComments(source: string): string {
  let out = ""
  let i = 0
  let quote: string | null = null
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    if (quote) {
      out += ch
      if (ch === "\\") { out += next ?? ""; i += 2; continue }
      if (ch === quote) quote = null
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; out += ch; i++; continue }
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++
      continue
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2)
      i = end === -1 ? source.length : end + 2
      continue
    }
    out += ch
    i++
  }
  return out
}

function violationsOf(source: string): string[] {
  const code = stripComments(source)
  return RULES.filter((r) => r.pattern.test(code)).map((r) => r.name)
}

describe("no native controls in renderer UI", () => {
  const files = SCAN_ROOTS.flatMap((root) => walk(root))
    .map((abs) => ({ abs, rel: relative(RENDERER_ROOT, abs).split(sep).join("/") }))
    .filter(({ rel }) => !rel.startsWith(EXCLUDED_PREFIX.split(sep).join("/")))

  const allow = new Set(ALLOWLIST)
  const report = files.map((f) => ({ ...f, violations: violationsOf(readFileSync(f.abs, "utf8")) }))

  it("uses shared controls instead of native <select>/date/time/color inputs and window dialogs", () => {
    const offenders = report
      .filter((f) => f.violations.length > 0 && !allow.has(f.rel))
      .map((f) => `${f.rel}: ${f.violations.join(", ")}`)
    expect(offenders, "Use components/ui/* (Select, DatePicker, ColorPicker, useConfirm…) instead:\n" + offenders.join("\n")).toEqual([])
  })

  it("allowlist only contains files that still violate (remove cleaned files)", () => {
    const byRel = new Map(report.map((f) => [f.rel, f.violations]))
    const stale = ALLOWLIST.filter((rel) => !byRel.has(rel) || byRel.get(rel)!.length === 0)
    expect(stale, "These files are clean now — remove them from ALLOWLIST:\n" + stale.join("\n")).toEqual([])
  })

  it("allowlist has no duplicates", () => {
    expect(ALLOWLIST.length).toBe(allow.size)
  })
})
