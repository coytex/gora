#!/usr/bin/env node
/**
 * Build gate of the web version: generates the route classification table from the real routers and fails on an
 * unclassified procedure (see src/web/route-table.ts). Runs the check spec on Electron's Node like `npm test` does.
 *
 *   node scripts/web-route-table.mjs [out.json]      # default out/web-route-table.json
 */
import { spawnSync } from "node:child_process"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const out = resolve(process.argv[2] ?? join(root, "out", "web-route-table.json"))
const result = spawnSync(process.execPath, [join(root, "scripts", "test.mjs"), "src/web/route-table.check.test.ts"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, WEB_ROUTE_TABLE_OUT: out },
})
if (result.status !== 0) {
  console.error("[web-route-table] FAILED: a procedure has no web decision (src/web/route-decisions.ts), or a decision is stale")
  process.exit(result.status ?? 1)
}
console.log(`[web-route-table] ok: ${out}`)
