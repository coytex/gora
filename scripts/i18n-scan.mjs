#!/usr/bin/env node
/**
 * Finds hard-coded user-facing text (Cyrillic in string literals, template
 * literals and JSX text) that should be a language-pack key.
 *
 *   node scripts/i18n-scan.mjs [paths...] [--json] [--count] [--latin]
 *
 * --latin looks for hard-coded ENGLISH text instead: JSX text and the title / placeholder / aria-label / alt / label
 * attributes with a literal that reads as words. A report for the extraction work; the test gates Cyrillic only.
 *
 * Paths default to src/renderer. Skipped: tests, the language packs
 * themselves, comments, console.* arguments, import specifiers, and any line
 * marked `i18n-ignore` (on the line itself or the line before), which is for
 * text that is not UI: regexes over user input, prompts sent to models,
 * fixtures. Exit code 1 when anything is found (unless --count).
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { join, relative } from "node:path"

const require = createRequire(import.meta.url)
const ts = require("typescript")

const CYRILLIC = /[А-Яа-яЁё]/
const args = process.argv.slice(2)
const json = args.includes("--json")
const countOnly = args.includes("--count")
const latin = args.includes("--latin")
const UI_ATTRS = /^(title|placeholder|aria-label|aria-description|alt|label|description|tooltip|emptyText|helperText)$/
const readsAsWords = (value) => /\p{L}{2,}/u.test(value.trim()) && !/^[a-z0-9_.:/#@-]+$/.test(value.trim()) && !/^[\W\d_]*$/u.test(value)
const roots = args.filter((a) => !a.startsWith("--"))
if (!roots.length) roots.push("src/renderer")

const skipFile = (path) =>
  /(__tests__|\.test\.|\.spec\.|\.stories\.)/.test(path) || /src\/shared\/i18n\/locales\//.test(path) || !/\.(ts|tsx|mts|cts)$/.test(path) || /\.d\.ts$/.test(path)

function walk(path, out) {
  const info = statSync(path)
  if (info.isDirectory()) { for (const name of readdirSync(path)) { if (name === "node_modules") continue; walk(join(path, name), out) } }
  else if (!skipFile(path)) out.push(path)
  return out
}

function isConsoleArg(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p)) {
      const callee = p.expression.getText()
      if (/^console\.\w+$/.test(callee) || /^(log|logger|debug)\.\w+$/.test(callee)) return true
    }
    if (ts.isBlock(p) || ts.isSourceFile(p)) return false
  }
  return false
}

function scanFile(file) {
  const text = readFileSync(file, "utf8")
  if (!latin && !CYRILLIC.test(text)) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lines = text.split("\n")
  const ignored = (line) => /i18n-ignore/.test(lines[line] ?? "") || /i18n-ignore/.test(lines[line - 1] ?? "")
  const found = []
  const report = (node, value) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line
    if (ignored(line) || isConsoleArg(node)) return
    found.push({ file, line: line + 1, text: value.replace(/\s+/g, " ").trim().slice(0, 160) })
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return
    if (latin) {
      if (ts.isJsxText(node) && readsAsWords(node.text)) report(node, node.text)
      else if (ts.isJsxAttribute(node) && UI_ATTRS.test(node.name.getText()) && node.initializer && ts.isStringLiteral(node.initializer) && readsAsWords(node.initializer.text)) report(node.initializer, node.initializer.text)
      ts.forEachChild(node, visit)
      return
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && CYRILLIC.test(node.text)) report(node, node.text)
    else if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join("…")
      if (CYRILLIC.test(parts)) report(node, parts)
    } else if (ts.isJsxText(node) && CYRILLIC.test(node.text)) report(node, node.text)
    else if (ts.isRegularExpressionLiteral(node) && CYRILLIC.test(node.text)) report(node, node.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

const files = roots.flatMap((root) => walk(root, []))
const results = files.flatMap(scanFile)
if (json) process.stdout.write(JSON.stringify(results.map((r) => ({ ...r, file: relative(process.cwd(), r.file) })), null, 1))
else if (countOnly) {
  const byFile = new Map()
  for (const r of results) byFile.set(r.file, (byFile.get(r.file) ?? 0) + 1)
  for (const [file, n] of [...byFile].sort((a, b) => b[1] - a[1])) console.log(`${n}\t${relative(process.cwd(), file)}`)
  console.log(`TOTAL\t${results.length}\t${byFile.size} files`)
} else {
  for (const r of results) console.log(`${relative(process.cwd(), r.file)}:${r.line}: ${r.text}`)
  console.log(`${results.length} hard-coded strings`)
}
process.exitCode = results.length && !countOnly ? 1 : 0
