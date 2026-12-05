#!/usr/bin/env node
// Checks that the key about to sign a release is the key the apps pin.
//
//   node scripts/release/check-pinned-key.mjs --actual <base64 public key of the signing key> [--mobile <update-ed25519.pub>]
//
// The desktop pins `RELEASE_PUBLIC_KEY_BASE64` in src/shared/release-key.ts (src/shared/release-pubkey.ts only re-exports it
// as the list the updater uses). A release signed with any other key is refused by every installed client, so a mismatch
// stops the publish. With --mobile the Gora Mobile pin (android/release-config/update-ed25519.pub) must be the same bytes.
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")

export function pinnedDesktopKey(file = join(root, "src/shared/release-key.ts")) {
  const m = /RELEASE_PUBLIC_KEY_BASE64\s*=\s*"([A-Za-z0-9+/=]+)"/.exec(readFileSync(file, "utf8"))
  if (!m) throw new Error(`no RELEASE_PUBLIC_KEY_BASE64 in ${file}`)
  return m[1]
}

export function isRawEd25519(key) {
  return typeof key === "string" && /^[A-Za-z0-9+/]{43}=$/.test(key) && Buffer.from(key, "base64").length === 32
}

export function compare({ actual, pinned, mobile }) {
  const problems = []
  if (!isRawEd25519(pinned)) problems.push("the desktop pin is not a raw 32-byte Ed25519 key")
  if (actual !== undefined && actual !== pinned) problems.push(`the signing key (${actual}) is not the key the desktop pins (${pinned})`)
  if (mobile !== undefined && mobile !== pinned) problems.push(`the mobile pin (${mobile}) differs from the desktop pin (${pinned})`)
  return problems
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

import { pathToFileURL } from "node:url"
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const pinned = pinnedDesktopKey()
    const mobileFile = arg("mobile")
    const problems = compare({ actual: arg("actual")?.trim(), pinned, mobile: mobileFile ? readFileSync(mobileFile, "utf8").trim() : undefined })
    if (problems.length > 0) { for (const p of problems) console.error(`refused: ${p}`); process.exit(1) }
    console.log(`ok: pinned key ${pinned}${mobileFile ? " (desktop and mobile agree)" : ""}`)
  } catch (error) {
    console.error(`check-pinned-key: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
}
