/**
 * After a plugin install ~/.claude holds plugins/ (linked into every run's
 * config folder) with a cache and marketplace clone. The roots the server hands
 * the attestation must let a private run through anyway.
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { attestPrivateAdapter, probePrivatePersistenceBoundary } from "../../main/lib/private-execution/attestation"
import type { PrivateProviderAdapter } from "../../main/lib/private-execution/contracts"

let home: string
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "gora-attest-roots-")))
  vi.stubEnv("HOME", home)
  vi.resetModules()
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

const adapter = (native: string): PrivateProviderAdapter => ({
  providerId: "claude-code", mode: "claude-no-session-persistence", nativeLogRoots: [native],
  fingerprint: async () => createHash("sha256").update("x").digest("hex"),
  execute: async () => "PRIVATE_CANARY_OK",
})
const probe = (canary: string) => { const stored: unknown[] = []; return probePrivatePersistenceBoundary({ canary, persist: (chunk) => stored.push(structuredClone(chunk)), readBack: () => stored }) }

// The server module graph is large: its first import is slow under a loaded run.
describe("claudeAttestationRoots after a plugin install", { timeout: 60_000 }, () => {
  it("lists the linked folders of a run's config dir and the plugin code folders to skip; none for other providers", async () => {
    const { claudeAttestationRoots } = await import("../private-execution-runtime")
    expect(await claudeAttestationRoots(false).linkedRoots).toEqual([])
    mkdirSync(join(home, ".claude/plugins/cache/mp/tool/1.0.0"), { recursive: true })
    mkdirSync(join(home, ".claude/plugins/marketplaces/mp"), { recursive: true })
    const roots = claudeAttestationRoots(true)
    expect(await roots.linkedRoots).toContain(join(home, ".claude/plugins"))
    expect(roots.ignoredTrees).toEqual([join(home, ".claude/plugins/cache"), join(home, ".claude/plugins/marketplaces")])
  })

  it("lets the attestation pass with a freshly installed plugin, a run folder linking plugins/, and a clone with a link inside", async () => {
    const { claudeAttestationRoots } = await import("../private-execution-runtime")
    const claude = join(home, ".claude"), gora = join(home, "gora"), run = join(gora, "claude-sessions", "sub1")
    mkdirSync(join(claude, "plugins/cache/mp/tool/1.0.0"), { recursive: true })
    mkdirSync(join(claude, "plugins/marketplaces/mp"), { recursive: true })
    writeFileSync(join(claude, "plugins/installed_plugins.json"), "{}")
    writeFileSync(join(claude, "plugins/cache/mp/tool/1.0.0/index.js"), "plugin code")
    symlinkSync("/etc", join(claude, "plugins/marketplaces/mp/odd-link"))
    mkdirSync(run, { recursive: true })
    symlinkSync(join(claude, "plugins"), join(run, "plugins"))
    const roots = claudeAttestationRoots(true)
    const attest = (linked: string[], ignored: string[]) => attestPrivateAdapter({ adapter: adapter(claude), model: "m", goraProfileRoots: [gora], linkedRoots: linked, ignoredTrees: ignored, persistenceProbe: probe })
    await expect(attest([], [])).rejects.toThrow("PRIVATE_CANARY_SCAN_SYMLINK")
    await expect(attest(await roots.linkedRoots, roots.ignoredTrees)).resolves.toBeTruthy()
  })
})
