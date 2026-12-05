import { createHash } from "node:crypto"
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type CommandEnvelope, type Grant, type InstallSpec } from "../../../../shared/executor-protocol"
import { GrantStore } from "../grant-store"
import { LocalExecutorAuditLog } from "../audit"
import { InstallCapability, type InstallCapabilityOptions, type InstallProcess, type ReviewedInstallSource } from "../capabilities/install"

const bytes = Buffer.from("reviewed publisher bytes")
const sha = createHash("sha256").update(bytes).digest("hex")
const token = (n = 1) => Buffer.alloc(16, n).toString("base64url")
const id = (prefix: string, n = 1) => `${prefix}-${token(n)}`
const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.useRealTimers() })

async function fixture(kind: InstallSpec["kind"] = "pkg", overrides: Partial<InstallSpec> = {}) {
  const temp = await mkdtemp(join(tmpdir(), "gora-install-test-"))
  cleanups.push(() => rm(temp, { force: true, recursive: true }))
  const identity: InstallSpec = { kind, identifier: kind === "mas" ? "123456" : "sample", displayName: "Sample", source: kind.startsWith("brew-") ? "homebrew/cask" : "https://example.test/sample", expectedTeamId: "TEAM123456", expectedSha256: sha, ...overrides }
  for (const key of ["expectedTeamId", "expectedSha256"] as const) if (identity[key] === undefined) delete identity[key]
  let now = 1_000_000
  const reports: unknown[] = []
  const store = new GrantStore({ autoStartTimers: false, clock: { wallNow: () => now, monotonicNow: () => BigInt(now) * 1_000_000n }, onCleanup: r => { reports.push(r) } })
  const grant: Grant = { version: 1, kind: "grant", grantId: id("grt"), requestId: id("req"), requestHash: "1".repeat(64), serverId: "server", deviceId: "mac", profileId: "profile", ownerId: "owner", taskId: "task", runId: "run", chatId: "chat", lineageRoot: ["root"], scopes: ["install.typed"], install: identity, approvalId: id("apr"), approvalKind: "in-app", issuedAt: now, deadlineAt: now + 900_000, durationMs: 900_000, endsWithTask: true, nonce: token(), alg: "Ed25519", kid: "mac", signature: Buffer.alloc(64).toString("base64url") }
  store.approve(grant, token())
  cleanups.push(async () => { store.close(); await store.whenIdle() })
  const command = (n = 1): CommandEnvelope => ({ version: 1, kind: "cmd", commandId: id("cmd", n), sessionId: token(), sequence: n, issuedAt: now, expiresAt: now + 60_000, grantId: id("grt"), agentPath: ["root"], taskId: "task", runId: "run", scope: "install.typed", op: "install.run", args: {} })
  const payload = kind === "brew-formula" ? { kind: "binary" as const } : kind === "dmg" || kind === "brew-cask" ? { kind: "dmg-app" as const, appName: "Sample.app" } : { kind: "pkg" as const }
  const review: ReviewedInstallSource = { identity, downloadUrl: "https://example.test/sample", sha256: sha, payload, version: "1.0" }
  const calls: InstallProcess[] = []
  const audit: unknown[] = []
  const run = vi.fn(async (fixed: InstallProcess) => {
    calls.push(fixed)
    if (fixed.argv[0] === "/usr/bin/hdiutil" && fixed.argv[1] === "attach") {
      const mount = fixed.argv[fixed.argv.indexOf("-mountpoint") + 1]
      await mkdir(join(mount, "Sample.app"), { recursive: true })
    }
    let stdout = ""
    if (fixed.argv[0] === "/usr/sbin/pkgutil") stdout = "Status: signed by a certificate trusted by macOS\n1. Developer ID Installer: Publisher (TEAM123456)\n"
    if (fixed.argv[0] === "/usr/bin/codesign" && fixed.argv[1] === "-dv") stdout = "TeamIdentifier=TEAM123456\n"
    if (fixed.argv[1] === "info") stdout = JSON.stringify(kind === "brew-formula" ? { formulae: [{ name: "sample", tap: identity.source, versions: { stable: "1.0" }, urls: { stable: { url: review.downloadUrl, checksum: sha } } }] } : { casks: [{ token: "sample", tap: identity.source, version: "1.0", url: review.downloadUrl, sha256: sha }] })
    return { exitCode: 0, stdout, stderr: "" }
  })
  const options: InstallCapabilityOptions = { grantStore: store, stagingParent: temp, homeDirectory: temp, audit: { record: async input => { audit.push(input); return {} as never } }, resolveReviewedSource: async () => review, fetchDownload: async function* () { yield bytes }, run, detachDiskImage: async mount => { await run({ argv: ["/usr/bin/hdiutil", "detach", mount], cwd: temp }); return true }, inspectArtifact: async () => ({ containsAgentControl: false }), resolveBrewPath: async () => "/opt/homebrew/bin/brew", brewDependenciesReady: async () => true, canWriteApplications: async () => true, needsAdmin: async () => false, masSignedIn: async () => true, verifyStoreReceipt: async () => true }
  return { temp, identity, store, review, command, calls, run, options, audit, reports, scope: { scopes: ["install.typed"] as const, install: identity }, expire() { now += 900_001; store.tick() } }
}

describe("reviewed typed installation", () => {
  it("requires an owner follow-up for newly resolved package signer/hash before execution", async () => {
    const f = await fixture("pkg", { expectedTeamId: undefined, expectedSha256: undefined })
    const confirm = vi.fn(async (details: any) => { expect(details).toMatchObject({ teamId: "TEAM123456", sha256: sha, identity: f.identity }); return false })
    f.options.confirmResolvedIdentity = confirm
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "SCOPE_DENIED" })
    expect(confirm).toHaveBeenCalledOnce(); expect(f.calls.some(c => c.argv[0] === "/usr/sbin/installer")).toBe(false)
  })
  it("uses the exact Store ID only in a native owner handoff and verifies delivered identity", async () => {
    const f = await fixture("mas", { expectedTeamId: undefined, expectedSha256: undefined })
    f.options.resolveStoreApplication = async () => ({ appId: "123456", bundleId: "com.example.Sample", name: "Sample", version: "1.0", storeUrl: "https://apps.apple.com/app/id123456" })
    f.options.resolveMasPath = async () => "/opt/homebrew/bin/mas"
    f.options.inspectInstalledStoreApplication = async () => ({ bundleId: "com.example.Sample", teamId: "TEAM123456", sha256: sha, source: "Mac App Store" })
    f.options.confirmResolvedIdentity = async () => true
    f.options.ownerHandoff = { pause: async () => {}, resume: async () => {} }
    const authorize = vi.fn(async () => ({ exitCode: 0 })); f.options.authorizeFixedCommand = authorize
    const install = new InstallCapability(f.options), result = await install.execute(f.command(), f.scope)
    expect(result).toMatchObject({ code: "ADMIN_REQUIRED", handoff: { action: { executable: "/opt/homebrew/bin/mas", args: ["install", "123456"] } } })
    expect(authorize).not.toHaveBeenCalled()
    if (result.ok || !result.handoff) throw new Error("missing handoff")
    expect(await install.runOwnerHandoff(result.handoff.id, { ownerInitiated: true })).toMatchObject({ ok: true, installed: true })
    expect(authorize).toHaveBeenCalledOnce()
  })
  it("pours an exact reviewed local bottle without a source build or extra dependencies", async () => {
    const f = await fixture("brew-formula", { expectedTeamId: undefined, source: "homebrew/core" })
    f.review.payload = { kind: "brew-bottle" }; f.review.bottleTag = "arm64_tahoe"
    f.options.confirmResolvedIdentity = async () => true
    const original = f.options.run!
    f.options.run = async (fixed, context) => { const result = await original(fixed, context); if (fixed.argv[1] === "info") { const value = JSON.parse(result.stdout); value.formulae[0].bottle = { stable: { files: { arm64_tahoe: { url: f.review.downloadUrl, sha256: sha } } } }; result.stdout = JSON.stringify(value) }; return result }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: true })
    const install = f.calls.find(c => c.argv[1] === "install")!
    expect(install.argv).toEqual(["/opt/homebrew/bin/brew", "install", "--formula", "--force-bottle", "--ignore-dependencies", expect.stringContaining("sample--1.0.arm64_tahoe.bottle.tar.gz")])
    expect(f.calls.some(c => c.argv.includes("--build-from-source"))).toBe(false)
  })
  it("refuses an already cancelled channel install before any source or download I/O", async () => {
    const f = await fixture()
    const source = vi.fn(f.options.resolveReviewedSource)
    f.options.resolveReviewedSource = source
    const controller = new AbortController()
    controller.abort()
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope, { signal: controller.signal })).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    expect(source).not.toHaveBeenCalled()
    expect(f.calls).toEqual([])
    expect(f.store.getStatus(id("grt")).ok).toBe(true)
  })

  it("aborts the channel's install download and cleans staging without revoking the grant", async () => {
    const f = await fixture()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, "removeEventListener")
    let downloadSignal: AbortSignal | undefined
    f.options.fetchDownload = async function* (_url, signal) {
      downloadSignal = signal
      yield bytes.subarray(0, 4)
      controller.abort()
      yield bytes.subarray(4)
    }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope, { signal: controller.signal })).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    expect(downloadSignal?.aborted).toBe(true)
    expect(f.calls).toEqual([])
    expect(await readdir(f.temp)).toEqual([])
    expect(f.store.getStatus(id("grt")).ok).toBe(true)
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function))
  })

  it("forwards cancellation into the fixed Terminal verification runner", async () => {
    const f = await fixture()
    const controller = new AbortController()
    f.options.run = undefined
    let processSignal: AbortSignal | undefined
    const runFixedInstall = vi.fn(async (_command, _scope, _fixed, context) => {
      processSignal = context?.signal
      controller.abort()
      return { ok: true as const, commandId: f.command().commandId, completion: Promise.resolve({ outcome: "cancelled" as const, exitCode: null, signal: null }) }
    })
    f.options.terminal = { runFixedInstall }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope, { signal: controller.signal })).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    expect(processSignal?.aborted).toBe(true)
    expect(runFixedInstall).toHaveBeenCalledTimes(1)
    expect(await readdir(f.temp)).toEqual([])
  })

  it("verifies a package before returning a fixed native owner handoff and removes staging after release", async () => {
    const f = await fixture()
    const capability = new InstallCapability(f.options)
    const result = await capability.execute(f.command(), f.scope)
    expect(result).toMatchObject({ ok: false, code: "ADMIN_REQUIRED", handoff: { authorization: "native-macos-dialog", ownerOnly: true, action: { executable: "/usr/sbin/installer", args: ["-pkg", expect.any(String), "-target", "/"] } } })
    expect(f.calls.map(c => c.argv[0])).toEqual(["/usr/sbin/pkgutil", "/usr/sbin/spctl"])
    expect(JSON.stringify(result)).not.toMatch(/sudo|osascript|password/)
    if (!result.ok && result.handoff) await capability.releaseOwnerHandoff(result.handoff.id)
    expect(await readdir(f.temp)).toEqual([])
  })

  it("rejects corrupted downloads before any OS verification or install", async () => {
    const f = await fixture()
    f.options.fetchDownload = async function* () { yield Buffer.from("tampered") }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "INSTALL_IDENTITY_MISMATCH" })
    expect(f.calls).toEqual([])
    expect(await readdir(f.temp)).toEqual([])
  })

  it.each(["pkg", "dmg", "brew-cask", "brew-formula", "mas"] as const)("fails closed for unreviewed %s", async kind => {
    const f = await fixture(kind)
    f.options.resolveReviewedSource = async () => undefined
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "INSTALL_IDENTITY_MISMATCH" })
    expect(f.calls).toEqual([])
  })

  it("verifies mounted app signature, signer and Gatekeeper before copying, then detaches and cleans", async () => {
    const f = await fixture("dmg")
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: true, installed: true, persistsAfterGrant: true })
    const argv = f.calls.map(c => c.argv)
    expect(argv).toContainEqual(["/usr/bin/codesign", "--verify", "--deep", "--strict", expect.stringContaining("Sample.app")])
    expect(argv).toContainEqual(["/usr/sbin/spctl", "--assess", "--type", "execute", expect.stringContaining("Sample.app")])
    expect(argv.findIndex(a => a[0] === "/usr/bin/ditto")).toBeGreaterThan(argv.findIndex(a => a[0] === "/usr/sbin/spctl" && a.includes("execute")))
    expect(argv.at(-1)?.slice(0, 2)).toEqual(["/usr/bin/hdiutil", "detach"])
    expect(await readdir(f.temp)).toEqual([])
    f.store.revoke(id("grt")); await f.store.whenIdle()
    expect(f.calls.filter(c => /uninstall|remove/.test(c.argv.join(" ")))).toEqual([])
  })

  it.each(["brew-cask", "brew-formula"] as const)("binds %s to the verified staged bytes through a generated local recipe", async kind => {
    const f = await fixture(kind)
    let recipe = ""
    const original = f.options.run!
    f.options.run = async (fixed, context) => {
      if (fixed.argv[1] === "install") recipe = await readFile(fixed.argv.at(-1)!, "utf8")
      return original(fixed, context)
    }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: true, installed: true })
    expect(recipe).toContain("file://")
    expect(recipe).toContain(sha)
    expect(f.calls.find(c => c.argv[1] === "install")?.env).toMatchObject({ HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_INSTALL_FROM_API: "1" })
    expect(await readdir(f.temp)).toEqual([])
  })

  it.each(["signature", "team", "gatekeeper", "persistence"])("rejects failed %s and never installs", async failure => {
    const f = await fixture("dmg")
    const original = f.options.run!
    f.options.run = async (fixed, context) => {
      const result = await original(fixed, context)
      if (failure === "signature" && fixed.argv.includes("--verify")) result.exitCode = 1
      if (failure === "team" && fixed.argv.includes("-dv")) result.stdout = "TeamIdentifier=OTHERTEAM1"
      if (failure === "gatekeeper" && fixed.argv.includes("execute")) result.exitCode = 1
      return result
    }
    if (failure === "persistence") f.options.inspectArtifact = async () => ({ containsAgentControl: true })
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: failure === "persistence" ? "PERSISTENCE_REJECTED" : "INSTALL_IDENTITY_MISMATCH" })
    expect(f.calls.some(c => c.argv[0] === "/usr/bin/ditto")).toBe(false)
    expect(await readdir(f.temp)).toEqual([])
  })

  it("does not download or automate App Store sign-in when the owner is signed out", async () => {
    const f = await fixture("mas")
    const fetcher = vi.fn(f.options.fetchDownload)
    f.options.fetchDownload = fetcher
    f.options.masSignedIn = async () => false
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "PERMISSION_MISSING", permission: "app-store-sign-in" })
    expect(fetcher).not.toHaveBeenCalled()
    expect(f.calls).toEqual([])
  })

  it("requires a verified store receipt and consumes the same signed staged package for mas", async () => {
    const f = await fixture("mas")
    f.options.verifyStoreReceipt = async () => false
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "INSTALL_IDENTITY_MISMATCH" })
    expect(f.calls.some(c => c.argv[0] === "/usr/sbin/installer" || c.argv[0] === "/usr/bin/mas")).toBe(false)
  })

  it("aborts a download on grant revocation and cleans staging", async () => {
    const f = await fixture()
    f.options.fetchDownload = async function* (_url, signal) { yield bytes.subarray(0, 4); f.store.revoke(id("grt")); expect(signal.aborted).toBe(true); yield bytes.subarray(4) }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    await f.store.whenIdle()
    expect(f.calls).toEqual([])
    expect(await readdir(f.temp)).toEqual([])
  })

  it("rejects changed effective identity, wrong session and arbitrary wire args before I/O", async () => {
    const f = await fixture()
    const capability = new InstallCapability(f.options)
    expect(await capability.execute(f.command(), { ...f.scope, install: { ...f.identity, source: "unreviewed" } })).toMatchObject({ ok: false, code: "INSTALL_IDENTITY_MISMATCH" })
    expect(await capability.execute({ ...f.command(2), sessionId: token(2) }, f.scope)).toMatchObject({ ok: false, code: "STALE_SESSION" })
    expect(await capability.execute({ ...f.command(3), args: { argv: ["sudo"] } } as unknown as CommandEnvelope, f.scope)).toMatchObject({ ok: false, code: "SCOPE_DENIED" })
    expect(f.calls).toEqual([])
  })

  it("requires a local owner action, pauses automation, and hands off only the frozen fixed command", async () => {
    const f = await fixture()
    const timeline: string[] = []
    f.options.ownerHandoff = { pause: async () => { timeline.push("pause") }, resume: async () => { timeline.push("resume") } }
    f.options.authorizeFixedCommand = async descriptor => {
      timeline.push("native-dialog")
      expect(Object.isFrozen(descriptor.action.args)).toBe(true)
      expect(descriptor.action.executable).toBe("/usr/sbin/installer")
      f.store.revoke(id("grt")); await f.store.whenIdle()
      expect(f.reports).toContainEqual(expect.objectContaining({ outcome: "UNCANCELLABLE", identity: "sample" }))
      return { exitCode: 0 }
    }
    const capability = new InstallCapability(f.options)
    const pending = await capability.execute(f.command(), f.scope)
    if (pending.ok || !pending.handoff) throw new Error("missing handoff")
    expect(timeline).toEqual([])
    expect(await capability.runOwnerHandoff(pending.handoff.id, { ownerInitiated: false } as unknown as { ownerInitiated: true })).toMatchObject({ ok: false, code: "SCOPE_DENIED" })
    expect(await capability.runOwnerHandoff(pending.handoff.id, { ownerInitiated: true })).toMatchObject({ ok: true })
    expect(timeline).toEqual(["pause", "native-dialog", "resume"])
    expect(await readdir(f.temp)).toEqual([])
    expect(f.audit).toContainEqual(expect.objectContaining({ event: "handoff.started" }))
    expect(f.audit).toContainEqual(expect.objectContaining({ event: "handoff.finished" }))
  })

  it("rechecks pending handoff bytes and never authorizes a changed package", async () => {
    const f = await fixture()
    const authorize = vi.fn(async () => ({ exitCode: 0 }))
    f.options.authorizeFixedCommand = authorize
    f.options.ownerHandoff = { pause: async () => {}, resume: async () => {} }
    const capability = new InstallCapability(f.options)
    const pending = await capability.execute(f.command(), f.scope)
    if (pending.ok || !pending.handoff) throw new Error("missing handoff")
    await writeFile(pending.handoff.action.args[1], "substituted")
    expect(await capability.runOwnerHandoff(pending.handoff.id, { ownerInitiated: true })).toMatchObject({ ok: false, code: "INSTALL_IDENTITY_MISMATCH" })
    expect(authorize).not.toHaveBeenCalled()
    expect(await readdir(f.temp)).toEqual([])
  })

  it("keeps disk-image cleanup possible after revocation", async () => {
    const f = await fixture("dmg")
    f.options.canWriteApplications = async () => { f.store.revoke(id("grt")); return true }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "GRANT_REVOKED" })
    await f.store.whenIdle()
    expect(f.calls.at(-1)?.argv.slice(0, 2)).toEqual(["/usr/bin/hdiutil", "detach"])
    expect(await readdir(f.temp)).toEqual([])
  })

  it("cleans a pending handoff when access expires without uninstalling anything", async () => {
    const f = await fixture()
    const pending = await new InstallCapability(f.options).execute(f.command(), f.scope)
    expect(pending).toMatchObject({ code: "ADMIN_REQUIRED" })
    f.expire(); await f.store.whenIdle()
    expect(await readdir(f.temp)).toEqual([])
    expect(f.calls).toHaveLength(2)
  })

  it("retains unknown native work and its staging until the owner confirms completion", async () => {
    const f = await fixture()
    const resume = vi.fn(async () => {})
    f.options.ownerHandoff = { pause: async () => {}, resume }
    f.options.authorizeFixedCommand = async () => { throw new Error("lost native completion") }
    const capability = new InstallCapability(f.options)
    const pending = await capability.execute(f.command(), f.scope)
    if (pending.ok || !pending.handoff) throw new Error("missing handoff")
    expect(await capability.runOwnerHandoff(pending.handoff.id, { ownerInitiated: true })).toMatchObject({ ok: false, code: "UNCANCELLABLE" })
    expect(await capability.runOwnerHandoff(pending.handoff.id, { ownerInitiated: true })).toMatchObject({ ok: false, code: "SCOPE_DENIED" })
    expect((await readdir(f.temp)).length).toBe(1)
    expect(resume).not.toHaveBeenCalled()
    f.store.revoke(id("grt")); await f.store.whenIdle()
    expect(f.reports).toContainEqual(expect.objectContaining({ outcome: "UNCANCELLABLE", identity: "sample" }))
    expect(f.store.broadControlQuiescent()).toBe(false)
    await capability.releaseOwnerHandoff(pending.handoff.id)
    expect(f.store.broadControlQuiescent()).toBe(true)
    expect(await readdir(f.temp)).toEqual([])
  })

  it("never deletes a live mount and retains a retryable local cleanup record", async () => {
    const f = await fixture("dmg")
    f.options.detachDiskImage = async () => false
    const capability = new InstallCapability(f.options)
    expect(await capability.execute(f.command(), f.scope)).toMatchObject({ ok: false, code: "UNCANCELLABLE", cleanupId: f.command().commandId })
    expect((await readdir(f.temp)).length).toBe(1)
    f.store.revoke(id("grt")); await f.store.whenIdle()
    expect(f.reports).toContainEqual(expect.objectContaining({ outcome: "UNCANCELLABLE" }))
    // Replace the trusted OS dependency itself, as an OS unmount retry would now succeed.
    let mounted = true
    const other = await fixture("dmg")
    other.options.detachDiskImage = async () => !mounted
    const retry = new InstallCapability(other.options)
    const result = await retry.execute(other.command(), other.scope)
    expect(result).toMatchObject({ code: "UNCANCELLABLE" })
    expect(await retry.execute(other.command(), other.scope)).toMatchObject({ code: "REPLAY_REJECTED" })
    mounted = false
    expect(await retry.retryCleanupFromOwner(other.command().commandId, { ownerInitiated: true })).toEqual({ ok: true })
    expect(await readdir(other.temp)).toEqual([])
  })

  it.each(["expectedTeamId", "expectedSha256"] as const)("requires reviewed %s before download", async field => {
    const f = await fixture("pkg", { [field]: undefined })
    const fetcher = vi.fn(f.options.fetchDownload)
    f.options.fetchDownload = fetcher
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ code: "INSTALL_IDENTITY_MISMATCH" })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(["tap", "token", "version", "url", "sha256"])("rejects changed brew %s before downloading", async field => {
    const f = await fixture("brew-cask")
    const original = f.options.run!
    f.options.run = async (fixed, context) => {
      const result = await original(fixed, context)
      if (fixed.argv[1] === "info") { const info = JSON.parse(result.stdout); info.casks[0][field] = "other"; result.stdout = JSON.stringify(info) }
      return result
    }
    const fetcher = vi.fn(f.options.fetchDownload)
    f.options.fetchDownload = fetcher
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ code: "INSTALL_IDENTITY_MISMATCH" })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each(["brew-cask", "brew-formula", "dmg"] as const)("offers a fixed owner action when %s requires admin without running it", async kind => {
    const f = await fixture(kind)
    f.options.needsAdmin = async () => true
    const capability = new InstallCapability(f.options)
    const result = await capability.execute(f.command(), f.scope)
    expect(result).toMatchObject({ ok: false, code: "ADMIN_REQUIRED", handoff: { ownerOnly: true, authorization: "native-macos-dialog", action: { executable: kind === "brew-formula" ? "/opt/homebrew/bin/brew" : "/usr/bin/ditto" } } })
    expect(f.calls.some(c => c.argv[1] === "install" || c.argv[0] === "/usr/bin/ditto")).toBe(false)
    if (!result.ok && result.handoff) await capability.releaseOwnerHandoff(result.handoff.id)
    expect(await readdir(f.temp)).toEqual([])
  })

  it("accepts the already signed-in owner's reviewed mas package without a second download", async () => {
    const f = await fixture("mas")
    const receipt = vi.fn(f.options.verifyStoreReceipt)
    f.options.verifyStoreReceipt = receipt
    const capability = new InstallCapability(f.options)
    const result = await capability.execute(f.command(), f.scope)
    expect(result).toMatchObject({ code: "ADMIN_REQUIRED" })
    expect(receipt).toHaveBeenCalledWith(expect.stringContaining("artifact.pkg"), "123456", expect.any(AbortSignal))
    if (!result.ok && result.handoff) await capability.releaseOwnerHandoff(result.handoff.id)
  })

  it("bridges verification through the fixed Terminal process-group runner", async () => {
    const f = await fixture()
    f.options.run = undefined
    const runFixedInstall = vi.fn(async (_command, _scope, fixed) => {
      const result = await f.run(fixed)
      fixed.onOutput?.("stdout", Buffer.from(result.stdout))
      return { ok: true as const, commandId: f.command().commandId, completion: Promise.resolve({ outcome: "success" as const, exitCode: 0, signal: null }) }
    })
    f.options.terminal = { runFixedInstall }
    const capability = new InstallCapability(f.options)
    const result = await capability.execute(f.command(), f.scope)
    expect(result).toMatchObject({ code: "ADMIN_REQUIRED" })
    expect(runFixedInstall).toHaveBeenCalledTimes(2)
    expect(runFixedInstall.mock.calls[0][0]).toMatchObject({ scope: "install.typed", op: "install.run", args: {} })
    if (!result.ok && result.handoff) await capability.releaseOwnerHandoff(result.handoff.id)
  })

  it("rejects a download over the 4 GiB cap without allocating a large test fixture", async () => {
    const f = await fixture()
    class Oversized extends Uint8Array { override get byteLength() { return 4 * 1024 ** 3 + 1 } }
    f.options.fetchDownload = async function* () { yield new Oversized(1) }
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ code: "LIMIT_EXCEEDED" })
    expect(f.calls).toEqual([])
    expect(await readdir(f.temp)).toEqual([])
  })

  it("does not lose in-flight ownership when the same command is attempted twice", async () => {
    const f = await fixture()
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    f.options.resolveReviewedSource = async () => { await gate; return f.review }
    const capability = new InstallCapability(f.options)
    const first = capability.execute(f.command(), f.scope)
    expect(await capability.execute(f.command(), f.scope)).toMatchObject({ code: "REPLAY_REJECTED" })
    expect(await capability.execute(f.command(), f.scope)).toMatchObject({ code: "REPLAY_REJECTED" })
    release()
    const result = await first
    if (!result.ok && result.handoff) await capability.releaseOwnerHandoff(result.handoff.id)
  })

  it("rechecks the generated formula recipe before native authorization", async () => {
    const f = await fixture("brew-formula")
    f.options.needsAdmin = async () => true
    f.options.ownerHandoff = { pause: async () => {}, resume: async () => {} }
    const authorize = vi.fn(async () => ({ exitCode: 0 }))
    f.options.authorizeFixedCommand = authorize
    const capability = new InstallCapability(f.options)
    const result = await capability.execute(f.command(), f.scope)
    if (result.ok || !result.handoff) throw new Error("missing handoff")
    await writeFile(result.handoff.action.args.at(-1)!, "system('unreviewed')")
    expect(await capability.runOwnerHandoff(result.handoff.id, { ownerInitiated: true })).toMatchObject({ code: "INSTALL_IDENTITY_MISMATCH" })
    expect(authorize).not.toHaveBeenCalled()
    expect(await readdir(f.temp)).toEqual([])
  })

  it.each(["owner-done", "two-minutes"] as const)("releases only the scoped input/frame pause after %s while retaining native inputs", async mode => {
    const f = await fixture()
    vi.useFakeTimers()
    const resume = vi.fn(async () => {})
    f.options.ownerHandoff = { pause: async () => {}, resume }
    let finish!: () => void, entered!: () => void
    const running = new Promise<void>(r => { entered = r })
    const gate = new Promise<void>(r => { finish = r })
    f.options.authorizeFixedCommand = async () => { entered(); await gate; return { exitCode: 0 } }
    const capability = new InstallCapability(f.options)
    const result = await capability.execute(f.command(), f.scope)
    if (result.ok || !result.handoff) throw new Error("missing handoff")
    const completion = capability.runOwnerHandoff(result.handoff.id, { ownerInitiated: true })
    await running
    if (mode === "owner-done") expect(await capability.finishOwnerPauseFromOwner(result.handoff.id, { ownerInitiated: true })).toEqual({ ok: true })
    else await vi.advanceTimersByTimeAsync(120_000)
    expect(resume).toHaveBeenCalledWith({ grantId: id("grt"), commandId: f.command().commandId, resumeAllowed: true })
    expect(resume).toHaveBeenCalledTimes(1)
    expect((await readdir(f.temp)).length).toBe(1)
    finish(); expect(await completion).toMatchObject({ ok: true })
    expect(resume).toHaveBeenCalledTimes(1)
    expect(await readdir(f.temp)).toEqual([])
  })

  it("records the formula identity through the real redacted audit sink without source URLs or payloads", async () => {
    const f = await fixture("brew-formula")
    const audit = new LocalExecutorAuditLog({ filePath: join(f.temp, "audit.jsonl"), now: () => 1_000, monotonicNow: () => 1_000n })
    f.options.audit = audit
    expect(await new InstallCapability(f.options).execute(f.command(), f.scope)).toMatchObject({ ok: true })
    const records = await audit.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ event: "cmd.completed", installIdentity: { kind: "brew-formula", identifier: "sample", teamId: "TEAM123456" }, outcome: "success" })
    const serialized = await readFile(join(f.temp, "audit.jsonl"), "utf8")
    expect(serialized).not.toContain(f.review.downloadUrl)
    expect(serialized).not.toContain(bytes.toString())
    expect(serialized).not.toContain("argv")
  })
})
