import { createHash, generateKeyPairSync } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { STANDING_DURATION_OPTIONS, exportEd25519PublicKey, generateEd25519KeyPair, standingDurationMs } from "../../../../shared/executor-protocol"
import { installRuntime } from "../../../runtime"
import type { SecretStore } from "../../../runtime/secret-store"
import { createTestRuntime } from "../../../runtime/testing"
import { DesktopMacExecutor } from "../lifecycle"
import { deriveExecutorId, loadExecutorSecret, saveExecutorSecret } from "../identity"

// The owner confirms every native dialog (pairing, standing mode); nothing else of Electron is reached.
const dialogs = vi.hoisted(() => ({ shown: [] as Array<{ message: string; detail: string }> }))
vi.mock("electron", () => ({ dialog: { showMessageBox: async (...args: unknown[]) => { dialogs.shown.push(args[args.length - 1] as { message: string; detail: string }); return { response: 1 } } } }))

const DAY = 24 * 60 * 60_000

describe("«Навсегда»: standing access with no end that returns by itself", () => {
  const directories: string[] = [], executors: DesktopMacExecutor[] = []
  afterEach(async () => {
    vi.unstubAllGlobals(); dialogs.shown.length = 0
    for (const executor of executors.splice(0)) await executor.shutdown()
    for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const calls = { decrypt: 0 }
  const secrets: SecretStore = {
    backend: "electron-safe-storage", isAvailable: () => true, isProtected: () => true,
    encryptString: plain => Buffer.from(`t:${plain}`), decryptString: cipher => { calls.decrypt++; return cipher.toString().slice(2) },
  }
  const newServer = () => { const signing = generateEd25519KeyPair(); return { serverSigningPublicKey: exportEd25519PublicKey(signing.publicKey), serverAgreementPublicKey: generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x! } }

  async function setup() {
    const directory = await mkdtemp(join(tmpdir(), "gora-executor-forever-")); directories.push(directory)
    const runtime = createTestRuntime({ profileRoot: directory, secrets }); installRuntime(runtime)
    const stateDirectory = join(runtime.host.paths.data, "mac-executor"), settings = join(stateDirectory, "settings.bin")
    await mkdir(stateDirectory, { recursive: true })
    await saveExecutorSecret(settings, secrets, { enabled: true })
    const connections: Array<unknown> = []
    const launch = async () => {
      const executor = new DesktopMacExecutor({ dataDirectory: runtime.host.paths.data, userDataDirectory: runtime.host.paths.userData, homeDirectory: runtime.host.paths.home, vaultPolicy: { cacheDirectory: join(directory, "vault-cache"), privateVolumeMountPoint: join(directory, "private-mount") }, getConnection: async () => (connections.shift() ?? null) as any, getWindow: () => null, registerNativeSurfaces: false })
      executors.push(executor)
      await executor.initialize(); await executor.whenPlainStateWritten()
      return executor
    }
    const home = newServer()
    async function pairOnce(executor: DesktopMacExecutor, pairingId: string, server = home) {
      const identity = await executor.pairings.loadOrCreateIdentity(), profileId = "profile-owner"
      const fingerprint = createHash("sha256").update(Buffer.from(server.serverSigningPublicKey, "base64url")).update(Buffer.from(identity.signingPublicKey, "base64url")).update(profileId, "utf8").digest("base64url").slice(0, 12)
      const hello = { serverId: deriveExecutorId(server.serverSigningPublicKey, "srv-"), profileId, ...server, pairingId, fingerprint }
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(hello), { status: 200 }))
      connections.push({ baseUrl: "http://127.0.0.1:1/", deviceToken: "t", profileId, label: "Server" })
      await executor.pair(); await executor.whenPlainStateWritten()
    }
    /** A paired Mac with access on and standing mode confirmed for the given term. */
    async function standing(duration: "forever" | "until-off" | "8h") {
      const executor = await launch()
      await executor.restoreAccess()
      await pairOnce(executor, "pair-one")
      await executor.setStanding({ scopes: ["files.rw"], duration })
      await executor.whenPlainStateWritten()
      return executor
    }
    const plain = async () => JSON.parse(await readFile(join(stateDirectory, "state.json"), "utf8"))
    return { launch, pairOnce, standing, plain, settings, newServer }
  }

  it("is one of the terms, has no length, and is not the first (default) one", () => {
    expect(STANDING_DURATION_OPTIONS).toContain("forever")
    expect(STANDING_DURATION_OPTIONS[0]).toBe("until-off")
    expect(standingDurationMs("forever")).toBeNull()
    expect(standingDurationMs("8h")).toBe(8 * 60 * 60_000)
  })

  it("is confirmed once in the native dialog, which says it has no end, and is stored without a deadline", async () => {
    const { standing, plain, settings } = await setup()
    const executor = await standing("forever")
    expect(executor.getState().standing).toMatchObject({ duration: "forever", deadlineAt: null, scopes: ["files.rw"] })
    const confirm = dialogs.shown[dialogs.shown.length - 1]!
    expect(confirm.message).toContain("бессрочно, пока вы сами не отключите")
    expect(confirm.detail).toContain("Доступ не истекает сам")
    // The safety rules are stated as before.
    expect(confirm.detail).toContain("sudo и автозапуск")
    expect(await loadExecutorSecret(settings, secrets)).toMatchObject({ enabled: true, standing: { duration: "forever", deadlineAt: null } })
    expect(await plain()).toMatchObject({ enabled: true, standing: true, forever: true })
  })

  it("comes back by itself after a restart, whatever the term", async () => {
    const forever = await setup()
    await (await forever.standing("forever")).shutdown()
    const again = await forever.launch()
    await again.whenAutoRestored()
    expect(again.getState()).toMatchObject({ enabled: true, standing: { duration: "forever", deadlineAt: null } })
    expect(again.getState().restoreRequired).toBeUndefined()

    // «До выключения» used to wait for the owner's click; plain access does not wait for it any more either.
    const untilOff = await setup()
    await (await untilOff.standing("until-off")).shutdown()
    expect((await untilOff.plain()).forever).toBeUndefined()
    calls.decrypt = 0
    const restored = await untilOff.launch()
    await restored.whenAutoRestored()
    expect(calls.decrypt).toBeGreaterThan(0)
    expect(restored.getState()).toMatchObject({ enabled: true, standing: { duration: "until-off" } })
    expect(restored.getState().restoreRequired).toBeUndefined()
  })

  it("«Всегда для этого набора прав» on the approval card turns on «Навсегда» for the asked scopes, keeping those already on", async () => {
    const { launch, pairOnce: pair, plain } = await setup()
    const executor = await launch()
    await executor.restoreAccess()
    await pair(executor, "pair-card")
    dialogs.shown.length = 0
    expect(await executor.enableStandingFromCard(["terminal"])).toBe(true)
    expect(executor.getState().standing).toMatchObject({ duration: "forever", deadlineAt: null, scopes: ["terminal"] })
    // The macOS dialog is the one of Settings, and it says there is no end.
    expect(dialogs.shown).toHaveLength(1)
    expect(dialogs.shown[0]!.message).toContain("бессрочно, пока вы сами не отключите")
    expect(await executor.enableStandingFromCard(["files.rw"])).toBe(true)
    expect(executor.getState().standing).toMatchObject({ duration: "forever", scopes: ["terminal", "files.rw"] })
    await executor.whenPlainStateWritten()
    expect(await plain()).toMatchObject({ enabled: true, standing: true, forever: true })
  })

  it("the card's «Всегда» does nothing while access is off", async () => {
    const { launch } = await setup()
    const executor = await launch()
    await executor.restoreAccess()
    await executor.setEnabled(false)
    await expect(executor.enableStandingFromCard(["terminal"])).rejects.toThrow()
    expect(executor.getState().standing).toBeUndefined()
  })

  it("never expires: a record from a year ago is restored, while a timed one past its deadline is dropped", async () => {
    const { standing, launch, settings } = await setup()
    const first = await standing("forever")
    const saved = await loadExecutorSecret<{ enabled: boolean; standing: Record<string, unknown> }>(settings, secrets)
    await first.shutdown()
    await saveExecutorSecret(settings, secrets, { enabled: true, standing: { ...saved!.standing, startedAt: Date.now() - 400 * DAY } })
    const old = await launch()
    await old.restoreAccess()
    expect(old.getState().standing).toMatchObject({ duration: "forever", deadlineAt: null })
    await old.shutdown()
    await saveExecutorSecret(settings, secrets, { enabled: true, standing: { ...saved!.standing, duration: "8h", startedAt: Date.now() - DAY, deadlineAt: Date.now() - 16 * 60 * 60_000 } })
    const expired = await launch()
    await expired.restoreAccess()
    expect(expired.getState()).toMatchObject({ enabled: true })
    expect(expired.getState().standing).toBeUndefined()
  })

  it("stays on after pairing again with the very same server, and the pairing dialog says so", async () => {
    const { standing, pairOnce } = await setup()
    const executor = await standing("forever")
    dialogs.shown.length = 0
    await new Promise(resolve => setTimeout(resolve, 25))
    await pairOnce(executor, "pair-two")
    expect(dialogs.shown[0]!.detail).toContain("останется включён")
    expect(executor.getState().standing).toMatchObject({ duration: "forever" })
  })

  it("is dropped by a pairing with another server, and «До выключения» by any re-pairing", async () => {
    const other = await setup()
    const executor = await other.standing("forever")
    dialogs.shown.length = 0
    await pairOnce(other, executor, "pair-other", other.newServer())
    expect(dialogs.shown[0]!.detail).not.toContain("останется включён")
    expect(executor.getState().standing).toBeUndefined()
    expect(await loadExecutorSecret(other.settings, secrets)).toEqual({ enabled: true })

    const same = await setup()
    const untilOff = await same.standing("until-off")
    await pairOnce(same, untilOff, "pair-two")
    expect(untilOff.getState().standing).toBeUndefined()
  })

  it("«Стоп», switching it off and switching access off end it at once, and it does not return after a restart", async () => {
    for (const end of [(e: DesktopMacExecutor) => e.ownerStop(), (e: DesktopMacExecutor) => e.setStanding(null), (e: DesktopMacExecutor) => e.setEnabled(false), (e: DesktopMacExecutor) => e.unpair()]) {
      const { standing, launch, plain } = await setup()
      const executor = await standing("forever")
      const ended = end(executor)
      if (end.toString().includes("ownerStop") || end.toString().includes("setStanding")) expect(executor.getState().standing).toBeUndefined() // synchronous
      await ended; await executor.whenPlainStateWritten()
      expect(executor.getState().standing).toBeUndefined()
      expect((await plain()).forever).toBeUndefined()
      await executor.shutdown()
      calls.decrypt = 0
      const again = await launch()
      await again.whenAutoRestored()
      // Access itself survives «Стоп» and ending standing mode, so it is read and restored; only switching access off or
      // unpairing leaves nothing to restore (and nothing is decrypted).
      const accessStaysOn = !end.toString().includes("setEnabled") && !end.toString().includes("unpair")
      if (accessStaysOn) expect(calls.decrypt).toBeGreaterThan(0); else expect(calls.decrypt).toBe(0)
      expect(again.getState().standing).toBeUndefined()
    }
  })
})

async function pairOnce(context: { pairOnce(executor: DesktopMacExecutor, pairingId: string, server?: any): Promise<void> }, executor: DesktopMacExecutor, pairingId: string, server?: unknown) {
  await new Promise(resolve => setTimeout(resolve, 25)) // the new pairing.bin must differ in modification time
  await context.pairOnce(executor, pairingId, server)
}
