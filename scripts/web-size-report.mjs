#!/usr/bin/env node
/**
 * Size report of the web build: what loads before the app draws (the critical set), what stays lazy, and whether the
 * budget holds. Reads out/web/bundle-report.json, which the web PWA Vite plugin writes at build time.
 *
 *   npm run build:web && npm run size:web            # prints the report; exit 1 when over budget or a heavy package is critical
 *   node scripts/web-size-report.mjs --json          # machine-readable
 *   node scripts/web-size-report.mjs <dir>           # another build directory
 */
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const dir = resolve(args.find((arg) => !arg.startsWith("--")) ?? join(root, "out", "web"))
const report = JSON.parse(readFileSync(join(dir, "bundle-report.json"), "utf8"))

const kb = (n) => `${(n / 1024).toFixed(0)} KB`
if (args.includes("--json")) {
  console.log(JSON.stringify(report))
} else {
  console.log(`Web build ${dir}`)
  console.log(`  chunks: ${report.chunkCount}, all JS raw: ${kb(report.totalRaw)}`)
  console.log(`  first load (critical): ${report.critical.length} chunks, ${kb(report.criticalRaw)} raw, ${kb(report.criticalBrotli)} brotli (budget ${kb(report.budget)})`)
  for (const chunk of report.critical.slice(0, 8)) console.log(`    ${chunk.file.padEnd(52)} ${kb(chunk.bytes).padStart(8)} raw ${kb(chunk.brotli).padStart(8)} br`)
  console.log("  largest lazy chunks (load on demand):")
  for (const chunk of report.largestLazy.slice(0, 8)) console.log(`    ${chunk.file.padEnd(52)} ${kb(chunk.bytes).padStart(8)}  ${chunk.packages.join(", ")}`)
}
if (report.violations.length > 0) {
  for (const violation of report.violations) console.error(`BUDGET: ${violation}`)
  process.exit(1)
}
if (!args.includes("--json")) console.log("  budget: ok")
