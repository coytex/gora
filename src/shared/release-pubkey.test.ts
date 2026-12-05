import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import { PINNED_RELEASE_PUBLIC_KEYS } from "./release-pubkey"
import { RELEASE_PUBLIC_KEY_BASE64 } from "./release-key"

// @ts-expect-error plain ESM script with no type declarations
import { compare, isRawEd25519, pinnedDesktopKey } from "../../scripts/release/check-pinned-key.mjs"

describe("the pinned release key", () => {
  it("is one raw Ed25519 key, written once and shared by the server and the updater", () => {
    expect(PINNED_RELEASE_PUBLIC_KEYS).toEqual([RELEASE_PUBLIC_KEY_BASE64])
    expect(isRawEd25519(RELEASE_PUBLIC_KEY_BASE64)).toBe(true)
    expect(Buffer.from(RELEASE_PUBLIC_KEY_BASE64, "base64")).toHaveLength(32)
    expect(pinnedDesktopKey()).toBe(RELEASE_PUBLIC_KEY_BASE64)
  })
  it("the publish check refuses another signing key and a mobile pin that differs", () => {
    const pinned = RELEASE_PUBLIC_KEY_BASE64
    expect(compare({ actual: pinned, pinned, mobile: pinned })).toEqual([])
    expect(compare({ actual: "deZsqcJtXE9cv0NwBkoPdsluArdCy9ZoezCW77N/ZlX=", pinned })[0]).toMatch(/is not the key the desktop pins/)
    expect(compare({ pinned, mobile: "AAAA" })[0]).toMatch(/mobile pin/)
    expect(compare({ actual: pinned, pinned: "not a key" })[0]).toMatch(/not a raw 32-byte/)
  })
  it("the command line says ok for the pinned key and exits 1 for another", () => {
    const run = (key: string) => spawnSync(process.execPath, ["scripts/release/check-pinned-key.mjs", "--actual", key], { encoding: "utf8", cwd: process.cwd(), env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } })
    expect(run(RELEASE_PUBLIC_KEY_BASE64).status).toBe(0)
    const bad = run("deZsqcJtXE9cv0NwBkoPdsluArdCy9ZoezCW77N/ZlX=")
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/refused/)
  })
})
