import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { EventEmitter } from "node:events"
import { afterEach, describe, expect, it, vi } from "vitest"

const f = vi.hoisted(() => ({ create: vi.fn(), power: undefined as any, executor: undefined as any }))
vi.mock("../../lib/vault/client", () => ({ VaultClient: { create: f.create } }))
vi.mock("../../lib/vault/self-test", () => ({ runVaultSelfTest: async () => ({ available: true, kdfProfile: { ops: 3, mem: 268435456 } }) }))
vi.mock("../../lib/finder/private-volume", () => ({ createPrivateFinderService: () => ({ status: async () => ({ state: "unmounted", safeForBroadControl: true, pendingRequests: 0 }), prepareForLock: async () => ({ safeForBroadControl: true }) }) }))
vi.mock("../../lib/finder/vault-backend", () => ({ createVaultFinderBackend: () => ({}) }))
vi.mock("../../lib/vault-owner/native", () => ({ createElectronVaultOwnerNative: async () => ({}) }))
vi.mock("../../lib/vault-owner/ipc", () => ({ registerVaultOwnerIpc: async () => () => {} }))
vi.mock("../../lib/mac-executor/lifecycle", () => ({ getMacExecutor: () => f.executor }))
vi.mock("electron", () => ({ get powerMonitor() { return f.power } }))

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.clearAllMocks() })
describe("cold offline owner recovery composition", () => {
  it("returns a locked owner surface without remote inventory, then discovers after reconnect", async () => {
    const directory = await mkdtemp(join(tmpdir(), "gora-cloud-offline-"))
    cleanup.push(() => rm(directory, { recursive: true, force: true }))
    const { installRuntime } = await import("../../runtime")
    const { createTestRuntime } = await import("../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot: directory }))
    f.power = new EventEmitter()
    const listVaults = vi.fn(async () => [{ vault_id: "22".repeat(16) }]), lock = vi.fn()
    const created = { listVaults, lock, status: () => ({ state: "locked", vaultId: null, needsHeadTrust: false, recoveryVerified: false, notices: [] }) }
    f.create.mockResolvedValue(created)
    const target = { kind: "server", serverId: "server-test", profileId: "profile-test" }
    let connected = false, changed: ((status: any) => void) | undefined
    const connection = {
      getActiveTarget: () => target,
      getStatus: () => ({ ...target, status: connected ? "connected" : "offline" }),
      getClient: () => { throw new Error("Network access is forbidden in this fixture") },
      onChange: (listener: typeof changed) => { changed = listener; return () => { changed = undefined } },
    }
    const { initializeDesktopCloud } = await import("../cloud-runtime")
    const cloud = await initializeDesktopCloud({ connection: connection as any, getWindow: () => null })
    cleanup.unshift(() => cloud!.dispose())
    expect((await cloud!.owner.getState()).state).toBe("locked")
    expect(listVaults).not.toHaveBeenCalled()
    connected = true
    changed?.(connection.getStatus())
    await vi.waitFor(() => expect(listVaults).toHaveBeenCalledOnce())
    await vi.waitFor(async () => expect((await cloud!.owner.getState()).vaultId).toBe("22".repeat(16)))
    const { createHash } = await import("node:crypto")
    const key = createHash("sha256").update("server-test:profile-test").digest("hex")
    expect(JSON.parse(await readFile(join(directory, "data/vault-client", key, "selection.json"), "utf8")).vaultId).toBe("22".repeat(16))
    await cloud!.vaultGate.lockFromOwner()
    expect(cloud!.vaultGate.state().state).toBe("locked")
    let finish!: () => void
    const nativePrompt = cloud!.withProtectedOwnerPrompt(() => new Promise<void>(resolve => { finish = resolve }))
    expect(cloud!.vaultGate.state().state).toBe("unknown")
    await expect(cloud!.vaultGate.lockFromOwner()).rejects.toThrow("системное окно")
    finish(); await nativePrompt
    const show = vi.fn(async () => {})
    f.executor = { hasBroadGrant: () => true }
    await expect(cloud!.withProtectedOwnerPrompt(show)).rejects.toThrow("доступ агентов")
    expect(show).not.toHaveBeenCalled()
    f.executor = undefined
  })
})
