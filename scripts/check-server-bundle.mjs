#!/usr/bin/env node
/**
 * Contract check for the bundles produced by scripts/build-server.mjs
 * (server-dist/server.cjs):
 *  1. the bundle never requires or imports "electron";
 *  2. every bare module it requires is either a Node builtin or one of the
 *     declared externals (deploy/server/package.server.json), so nothing is
 *     missing from the image at runtime;
 *  3. the bundled ACP provider carries the patches from scripts/patch-acp-provider.mjs
 *     (server.cjs only; blender-mcp.cjs is the stdio Blender MCP server).
 * Exit code 1 on any violation (same pattern as scripts/check-board-runtime-bundle.ts).
 */
import { existsSync, readFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const BUNDLES = ["server.cjs", "blender-mcp.cjs", "preview-worker.cjs"].map((name) => join(ROOT, "server-dist", name))
const SERVER_PACKAGE = join(ROOT, "deploy", "server", "package.server.json")

let exitCode = 0
for (const BUNDLE of BUNDLES) {
if (!existsSync(BUNDLE)) {
  console.error(`[check-server-bundle] missing ${BUNDLE}; run: node scripts/build-server.mjs`)
  process.exit(1)
}
const source = readFileSync(BUNDLE, "utf8")
const lines = source.split("\n")
const failures = []

// A `require(` directly preceded by a quote or backtick is source text inside
// a string (e.g. ajv's code generator emits `require("ajv/dist/runtime/...")`
// as a template), not a call this bundle makes.
const NOT_IN_STRING = String.raw`(?<!["'\x60])`

// 1. No electron.
const electronPatterns = [
  new RegExp(String.raw`${NOT_IN_STRING}\brequire\(\s*["']electron(?:\/[^"']*)?["']\s*\)`),
  /\bimport\(\s*["']electron(?:\/[^"']*)?["']\s*\)/,
  /\bfrom\s+["']electron(?:\/[^"']*)?["']/,
]
lines.forEach((line, index) => {
  for (const pattern of electronPatterns) {
    if (pattern.test(line)) {
      failures.push(`line ${index + 1}: references electron: ${line.trim().slice(0, 160)}`)
      break
    }
  }
})

// 2. Every bare require is a builtin or a declared external.
const declared = Object.keys(JSON.parse(readFileSync(SERVER_PACKAGE, "utf8")).dependencies ?? {})
const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]))
function isDeclared(specifier) {
  const parts = specifier.split("/")
  const pkg = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]
  if (declared.includes(pkg)) return true
  // Platform packages of @openai/codex (optional dependencies installed on Linux).
  return /^@openai\/codex-[a-z0-9-]+$/.test(pkg)
}
const bareRequire = new RegExp(String.raw`${NOT_IN_STRING}\brequire\(\s*["']([^"'./][^"']*)["']\s*\)`, "g")
const unexpected = new Map()
for (const match of source.matchAll(bareRequire)) {
  const specifier = match[1]
  if (builtins.has(specifier) || isDeclared(specifier)) continue
  unexpected.set(specifier, (unexpected.get(specifier) ?? 0) + 1)
}
for (const [specifier, count] of unexpected) {
  failures.push(`undeclared external require("${specifier}") ×${count}; add it to deploy/server/package.server.json or bundle it`)
}

// 3. @mcpc-tech/acp-ai-provider is bundled from node_modules, so the server ships
// exactly what the Mac's node_modules holds: it must carry the patches from
// scripts/patch-acp-provider.mjs (applied by postinstall).
if (BUNDLE.endsWith("/server.cjs")) {
  if (!source.includes("async extMethod(method, params)")) {
    failures.push("bundled @mcpc-tech/acp-ai-provider lacks the extMethod patch; run: node scripts/patch-acp-provider.mjs")
  }
  if (source.includes("Unsupported ACP extension notification")) {
    failures.push("bundled @mcpc-tech/acp-ai-provider still rejects extension notifications; run: node scripts/patch-acp-provider.mjs")
  }
  if (!/error: toCatchableError\([\w$]+, this\.stderrChunks\.join\(""\)\)\s*\}\);\s*controller\.close\(\);/.test(source)) {
    failures.push("bundled @mcpc-tech/acp-ai-provider leaves the stream open after a provider error; run: node scripts/patch-acp-provider.mjs")
  }

}

if (failures.length > 0) {
  console.error(`[check-server-bundle] ${failures.length} violation(s) in ${BUNDLE}:`)
  for (const failure of failures) console.error(`  - ${failure}`)
  exitCode = 1
  continue
}

const externals = new Set()
for (const match of source.matchAll(bareRequire)) {
  if (!builtins.has(match[1])) externals.add(match[1])
}
console.log(
  `[check-server-bundle] OK ${BUNDLE.split("/").pop()}: ${(source.length / 1024 / 1024).toFixed(1)} MB, no electron; ` +
    `externals: ${[...externals].sort().join(", ") || "(none)"}`,
)
}
process.exit(exitCode)
