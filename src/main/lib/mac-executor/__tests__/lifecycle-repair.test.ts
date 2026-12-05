import { createHash, generateKeyPairSync } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { exportEd25519PublicKey, generateEd25519KeyPair } from "../../../../shared/executor-protocol"
import { installRuntime } from "../../../runtime"
import type { SecretStore } from "../../../runtime/secret-store"
import { createTestRuntime } from "../../../runtime/testing"
import { DesktopMacExecutor } from "../lifecycle"
import { deriveExecutorId, saveExecutorSecret } from "../identity"

// The owner confirms the pairing dialog; nothing else of Electron is reached (no connection is made).
vi.mock("electron", () => ({ dialog: { showMessageBox: async () => ({ response: 1 }) } }))

describe("pairing again with the same server keeps the plain state file current", () => {
  const directories: string[] = [], executors: DesktopMacExecutor[] = []
  afterEach(async () => {
    vi.unstubAllGlobals()
    for (const executor of executors.splice(0)) await executor.shutdown()
    for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const secrets: SecretStore = {
    backend: "electron-safe-storage", isAvailable: () => true, isProtected: () => true,
    encryptString: plain => Buffer.from(`t:${plain}`), decryptString: cipher => cipher.toString().slice(2),
  }

  async function setup() {
    const directory = await mkdtemp(join(tmpdir(), "gora-executor-repair-")); directories.push(directory)
    const runtime = createTestRuntime({ profileRoot: directory, secrets }); installRuntime(runtime)
    const stateDirectory = join(runtime.host.paths.data, "mac-executor")
    await mkdir(stateDirectory, { recursive: true })
    await saveExecutorSecret(join(stateDirectory, "settings.bin"), secrets, { enabled: true })
    // getConnection answers once per pair(); the reconnect after confirming then finds none and stays stopped.
    const connections: Array<unknown> = []
    const launch = async () => {
      const executor = new DesktopMacExecutor({ dataDirectory: runtime.host.paths.data, userDataDirectory: runtime.host.paths.userData, homeDirectory: runtime.host.paths.home, vaultPolicy: { cacheDirectory: join(directory, "vault-cache"), privateVolumeMountPoint: join(directory, "private-mount") }, getConnection: async () => (connections.shift() ?? null) as any, getWindow: () => null, registerNativeSurfaces: false })
      executors.push(executor)
      await executor.initialize(); await executor.whenPlainStateWritten()
      return executor
    }
    const signing = generateEd25519KeyPair(), serverSigningPublicKey = exportEd25519PublicKey(signing.publicKey)
    const serverAgreementPublicKey = generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!
    async function pairOnce(executor: DesktopMacExecutor, pairingId: string) {
      const identity = await executor.pairings.loadOrCreateIdentity(), profileId = "profile-owner"
      const fingerprint = createHash("sha256").update(Buffer.from(serverSigningPublicKey, "base64url")).update(Buffer.from(identity.signingPublicKey, "base64url")).update(profileId, "utf8").digest("base64url").slice(0, 12)
      const hello = { serverId: deriveExecutorId(serverSigningPublicKey, "srv-"), profileId, serverSigningPublicKey, serverAgreementPublicKey, pairingId, fingerprint }
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(hello), { status: 200 }))
      connections.push({ baseUrl: "http://127.0.0.1:1/", deviceToken: "t", profileId, label: "Server" })
      await executor.pair(); await executor.whenPlainStateWritten()
    }
    return { launch, pairOnce, stateDirectory }
  }

  it("a re-pair with the same server and a relaunch still offers «restore»", async () => {
    const { launch, pairOnce, stateDirectory } = await setup()
    const first = await launch()
    await first.restoreAccess()
    await pairOnce(first, "pair-one")
    expect(first.getState().pairedServer).toMatchObject({ profileId: "profile-owner", label: "Server" })
    await new Promise(resolve => setTimeout(resolve, 25)) // the new pairing.bin must differ in modification time
    await pairOnce(first, "pair-two")
    await first.shutdown()
    const plain = JSON.parse(await readFile(join(stateDirectory, "state.json"), "utf8"))
    expect(plain).toMatchObject({ enabled: true, paired: { profileId: "profile-owner" } })
    const second = await launch()
    expect(second.getState()).toMatchObject({ enabled: false, restoreRequired: true })
    expect(second.getState().pairedServer).toMatchObject({ profileId: "profile-owner" })
  })

  it("unpairing and a relaunch show the unpaired state, not a dropped one", async () => {
    const { launch, pairOnce } = await setup()
    const first = await launch()
    await first.restoreAccess()
    await pairOnce(first, "pair-one")
    await first.unpair(); await first.whenPlainStateWritten(); await first.shutdown()
    const second = await launch()
    expect(second.getState()).toMatchObject({ enabled: false, restoreRequired: true })
    expect(second.getState().pairedServer).toBeUndefined()
  })
})
