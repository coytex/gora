#!/usr/bin/env node
/**
 * `npm test [vitest args / paths]` - runs vitest on Electron's bundled Node.
 *
 * better-sqlite3 and node-pty are rebuilt for Electron's ABI by `postinstall`
 * (electron-rebuild), so a plain `vitest` on the system node cannot load them.
 * ELECTRON_RUN_AS_NODE=1 makes the Electron binary behave as a Node binary.
 *
 *   npm test                                  # whole suite, one run
 *   npm test src/main/lib/runs                # a directory
 *   npm test src/shared/board-sync-events.test.ts -t "dedupe"
 *   npm test -- --watch                       # watch mode
 */
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const require = createRequire(import.meta.url)

// `require("electron")` from plain Node yields the path of the Electron binary.
const electronBinary = require("electron")
const vitestEntry = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs")

const args = process.argv.slice(2)
const watch = args.includes("--watch") || args.includes("-w")
const vitestArgs = watch ? args.filter((a) => a !== "--watch" && a !== "-w") : ["run", ...args]

const result = spawnSync(electronBinary, [vitestEntry, ...vitestArgs], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
})
if (result.error) {
  console.error(`[test] could not start Electron's Node: ${result.error.message}`)
  process.exit(1)
}
process.exit(result.status ?? 1)
