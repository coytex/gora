#!/usr/bin/env node
/**
 * Bundle the release CLI (src/server/release-cli.ts) into one plain-Node file
 * with no dependencies: `server-dist/gora-release.cjs`. Run it with any node
 * >= 20 on the host (or in a throwaway node container), see gora-release.sh.
 *
 *   node scripts/release/build-cli.mjs
 */
import { build } from "esbuild"
import { chmodSync, mkdirSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const OUT = join(ROOT, "server-dist", "gora-release.cjs")
mkdirSync(dirname(OUT), { recursive: true })
await build({
  entryPoints: [join(ROOT, "src/server/release-cli.ts")],
  outfile: OUT, bundle: true, platform: "node", target: "node20", format: "cjs",
  define: { GORA_RELEASE_CLI_MAIN: "true" },
  // The CLI imports only node built-ins; any other dependency would be a mistake.
  external: [],
  logLevel: "warning",
})
chmodSync(OUT, 0o755)
console.log(OUT)
