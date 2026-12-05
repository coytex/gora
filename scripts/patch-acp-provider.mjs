#!/usr/bin/env node
/**
 * Source patches for @mcpc-tech/acp-ai-provider:
 *   - the ACP extension methods (`extMethod` / `extNotification`) that Cursor-style
 *     agents call, which the package does not implement (other agents' extension
 *     notifications, such as Codex's `_auth/status_update`, are ignored);
 *   - the language-model stream is closed after a provider error: the package
 *     enqueues the error but leaves the stream open, so a failed prompt (e.g. a
 *     Codex usage limit) kept the turn `running` forever.
 *
 * This is a source-level patch of a package in node_modules, so it is strict:
 *   - it only knows how to patch EXPECTED_VERSION, the exact version pinned in
 *     package.json; any other installed version fails instead of being guessed at;
 *   - a file where an insertion point cannot be found fails;
 *   - every patch is applied once (detected by its signature) and re-verified
 *     before the script reports success;
 *   - any failure exits 1, so `npm install` (postinstall) stops loudly.
 *
 * When bumping the dependency: change the pin in package.json and EXPECTED_VERSION
 * together, then run this script and `npm test` to re-validate the patch.
 *
 *   node scripts/patch-acp-provider.mjs           # apply (idempotent), then verify
 *   node scripts/patch-acp-provider.mjs --check   # verify only; never writes
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const PACKAGE = "@mcpc-tech/acp-ai-provider"
const EXPECTED_VERSION = "0.3.3"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const packageDir = join(root, "node_modules", PACKAGE)
const targets = ["index.mjs", "index.cjs"].map((name) => join(packageDir, name))

const extensionMethods = `  async extMethod(method, params) {
    switch (method) {
      case "cursor/update_todos":
        return {
          outcome: {
            outcome: "accepted",
            todos: Array.isArray(params?.todos) ? params.todos : []
          }
        };
      case "cursor/create_plan":
        return { outcome: { outcome: "accepted" } };
      case "cursor/ask_question":
        return {
          outcome: {
            outcome: "skipped",
            reason: "Gora interactive question bridge is unavailable in this background turn"
          }
        };
      case "cursor/task":
        return {
          outcome: {
            outcome: "completed",
            agentId: params?.agentId,
            durationMs: params?.durationMs
          }
        };
      default:
        if (typeof method === "string" && method.startsWith("cursor/")) {
          return {};
        }
        throw new Error(\`Unsupported ACP extension method: \${method}\`);
    }
  }
  async extNotification(method, _params) {
    // Notifications need no answer: ignore every extension (cursor/*, Codex _auth/*, …).
    return;
  }
`

const streamErrorEnqueue = `          controller.enqueue({
            type: "error",
            error: toCatchableError(error, this.stderrChunks.join(""))
          });
`

/** Each patch: `signature` marks it applied; `apply` returns the patched source or null when its anchor is missing. */
const PATCHES = [
  {
    name: "extension methods",
    signature: "async extMethod(method, params)",
    apply: (source) => {
      const marker = "  writeTextFile(_params) {"
      return source.includes(marker) ? source.replace(marker, `${extensionMethods}${marker}`) : null
    },
  },
  {
    // Installs patched before notifications were ignored still throw for non-cursor ones.
    name: "ignore extension notifications",
    signature: "// Notifications need no answer",
    apply: (source) => {
      const old = `    if (typeof method === "string" && method.startsWith("cursor/")) return;
    throw new Error(\`Unsupported ACP extension notification: \${method}\`);
`
      return source.includes(old)
        ? source.replace(old, "    // Notifications need no answer: ignore every extension (cursor/*, Codex _auth/*, …).\n    return;\n")
        : null
    },
  },
  {
    name: "close the stream after a provider error",
    signature: `${streamErrorEnqueue}          controller.close();\n`,
    apply: (source) => {
      const occurrences = source.split(streamErrorEnqueue).length - 1
      return occurrences === 1 ? source.replace(streamErrorEnqueue, `${streamErrorEnqueue}          controller.close();\n`) : null
    },
  },
]

function fail(message) {
  console.error(`[patch-acp-provider] FAILED: ${message}`)
  process.exit(1)
}

const checkOnly = process.argv.includes("--check")

const manifestPath = join(packageDir, "package.json")
if (!existsSync(manifestPath)) {
  fail(`${PACKAGE} is not installed (${manifestPath} missing); run npm install`)
}
const installed = JSON.parse(readFileSync(manifestPath, "utf8")).version
if (installed !== EXPECTED_VERSION) {
  fail(
    `${PACKAGE}@${installed} is installed but this patch is written for ${EXPECTED_VERSION}. ` +
      `Re-validate the patch against the new version, then update the pin in package.json and EXPECTED_VERSION here.`,
  )
}

let applied = 0
for (const target of targets) {
  if (!existsSync(target)) fail(`${target} is missing`)
  let source = readFileSync(target, "utf8")
  for (const patch of PATCHES) {
    if (source.includes(patch.signature)) continue
    if (checkOnly) fail(`${target} lacks the "${patch.name}" patch (run: node scripts/patch-acp-provider.mjs)`)
    const next = patch.apply(source)
    if (next === null) fail(`insertion point for "${patch.name}" not found in ${target}; the package layout changed`)
    writeFileSync(target, next)
    source = readFileSync(target, "utf8")
    if (!source.includes(patch.signature)) fail(`${target} still lacks "${patch.name}" after writing`)
    applied++
  }
}
console.log(`[patch-acp-provider] ${PACKAGE}@${installed}: ${applied} patch(es) applied, ${PATCHES.length * targets.length - applied} already present`)
