/**
 * simplify-project-chat-navigation: "workspace" is an internal identifier, not
 * user-facing vocabulary. Project -> main chat -> chats is what the UI says.
 *
 * Scans renderer sources for string literals and JSX text that read like prose
 * ("workspace" as a word, in text with whitespace). Bare identifiers/keys such
 * as "workspace", "workspaces" or "workspace.read" are allowed.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { describe, expect, it } from "vitest"
import { ALL_SHORTCUT_ACTIONS, CATEGORY_LABELS } from "../lib/hotkeys/shortcut-registry"

const RENDERER_ROOT = join(__dirname, "..")
const WORD = /\bworkspaces?\b/i
const EXCLUDED = [
  `features${sep}diary${sep}workspace.tsx`,
]

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue
      walk(path, out)
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(path)
    }
  }
  return out
}

interface Literal { text: string; jsx: boolean }

/** Extracts string/template literals and JSX text nodes; comments are skipped. */
function extractLiterals(source: string): Literal[] {
  const literals: Literal[] = []
  let code = ""
  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++
      continue
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2)
      i = end === -1 ? source.length : end + 2
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1
      let text = ""
      while (j < source.length && source[j] !== ch) {
        if (source[j] === "\\") { text += source[j + 1] ?? ""; j += 2; continue }
        if (ch !== "`" && source[j] === "\n") break
        text += source[j]
        j++
      }
      literals.push({ text: ch === "`" ? text.replace(/\$\{[^}]*\}/g, "") : text, jsx: false })
      code += '""'
      i = j + 1
      continue
    }
    code += ch
    i++
  }
  for (const match of code.matchAll(/>([^<>{}]+)</g)) literals.push({ text: match[1]!, jsx: true })
  return literals
}

function findOffenders(): string[] {
  const offenders: string[] = []
  for (const file of walk(RENDERER_ROOT)) {
    const rel = relative(RENDERER_ROOT, file)
    if (EXCLUDED.some((part) => rel.includes(part))) continue
    for (const { text, jsx } of extractLiterals(readFileSync(file, "utf8"))) {
      const trimmed = text.trim()
      if (!WORD.test(trimmed)) continue
      if (trimmed.startsWith("[")) continue // log tags
      if (!jsx && !/\s/.test(trimmed)) continue // identifiers and keys
      offenders.push(`${rel}: ${trimmed.replace(/\s+/g, " ").slice(0, 120)}`)
    }
  }
  return offenders
}

describe("renderer vocabulary", () => {
  it("has no user-facing 'workspace' strings", () => {
    const offenders = findOffenders()
    if (offenders.length > 0) console.log(`Offenders (${offenders.length}):\n${offenders.join("\n")}`)
    expect(offenders).toEqual([])
  })

  it("keeps workspace/рабоч out of shortcut labels and categories", () => {
    const labels = [...ALL_SHORTCUT_ACTIONS.map((action) => action.label), ...Object.values(CATEGORY_LABELS)]
    for (const label of labels) expect(label).not.toMatch(/workspace|рабоч/i)
  })
})
