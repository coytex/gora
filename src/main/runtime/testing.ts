import { randomUUID } from "node:crypto"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { EventSink } from "./events"
import type { Lifecycle } from "./lifecycle"
import { CapabilityError, type CapabilityCode, type NativeOps } from "./native"
import { createNodeEventSink } from "./node/events"
import { createNodeLifecycle } from "./node/lifecycle"
import type { SecretStore } from "./secret-store"
import type { Runtime, RuntimeHost, RuntimePaths, RuntimeResources } from "./types"

export interface TestRuntimeOptions {
  /** Profile root. Defaults to a fresh temp directory. */
  profileRoot?: string
  isPackaged?: boolean
  version?: string
  paths?: Partial<RuntimePaths>
  resources?: Partial<RuntimeResources>
  /** Defaults to `createTestSecretStore()` (reversible plaintext, not protected). */
  secrets?: SecretStore
  /** Defaults to an in-memory sequenced sink: subscribe to assert what was published. */
  events?: EventSink
  /** Defaults to `createTestNativeOps()`: every operation is unsupported. */
  native?: NativeOps
  /** Defaults to `createTestLifecycle()`: headless, always online, relaunch unsupported. */
  lifecycle?: Lifecycle
}

/**
 * Lifecycle for vitest: the headless Node implementation reporting runtime
 * kind "test" (so `relaunch()` throws `CapabilityError("lifecycle.relaunch", "test")`).
 */
export function createTestLifecycle() {
  return createNodeLifecycle({ runtimeKind: "test" })
}

const TEST_SECRET_PREFIX = Buffer.from("GORA-TEST-PLAINTEXT:")

/**
 * Reversible plaintext codec for vitest (same prefix as the smoke-test mode in
 * src/main/index.ts). Reports `isProtected() === false` like the plan says;
 * pass `{ protected: true }` for tests that exercise code which refuses to
 * save secrets without protection (SafeStorageJsonStore).
 */
export function createTestSecretStore(
  options: { protected?: boolean } = {},
): SecretStore {
  return {
    backend: "test-plaintext",
    isProtected: () => options.protected ?? false,
    isAvailable: () => true,
    encryptString: (plain) =>
      Buffer.concat([TEST_SECRET_PREFIX, Buffer.from(plain, "utf8")]),
    decryptString: (cipher) => {
      if (!cipher.subarray(0, TEST_SECRET_PREFIX.length).equals(TEST_SECRET_PREFIX)) {
        throw new Error("Value was not written by the test plaintext store")
      }
      return cipher.subarray(TEST_SECRET_PREFIX.length).toString("utf8")
    },
  }
}

const TEST_NATIVE_METHODS: Array<[keyof NativeOps, CapabilityCode]> = [
  ["pickFiles", "native.pickFiles"],
  ["pickDirectory", "native.pickDirectory"],
  ["saveFile", "native.saveFile"],
  ["openExternal", "native.openExternal"],
  ["openPath", "native.openPath"],
  ["showItemInFolder", "native.showItemInFolder"],
  ["trash", "native.trash"],
  ["clipboardWrite", "native.clipboard"],
  ["notify", "native.notify"],
]

/**
 * NativeOps for vitest: every operation rejects with CapabilityError (runtime
 * "test") unless the test supplies an implementation, e.g.
 * `createTestNativeOps({ pickDirectory: async () => "/tmp/project" })`.
 */
export function createTestNativeOps(overrides: Partial<NativeOps> = {}): NativeOps {
  const ops: Record<string, unknown> = {}
  for (const [method, capability] of TEST_NATIVE_METHODS) {
    ops[method] = async () => {
      throw new CapabilityError(capability, "test")
    }
  }
  return { ...(ops as unknown as NativeOps), ...overrides }
}

/**
 * In-memory runtime for vitest: `installRuntime(createTestRuntime())` replaces
 * `vi.mock("electron")` for path lookups. Paths derive from `profileRoot`
 * exactly like the Electron host derives them from userData.
 */
export function createTestRuntime(options: TestRuntimeOptions = {}): Runtime {
  const profileRoot =
    options.profileRoot ?? mkdtempSync(join(tmpdir(), "gora-test-runtime-"))
  const paths: RuntimePaths = {
    profileRoot,
    userData: profileRoot,
    data: join(profileRoot, "data"),
    logs: join(profileRoot, "logs"),
    claudeSessions: join(profileRoot, "claude-sessions"),
    assets: join(profileRoot, "assets"),
    staging: join(profileRoot, "staging"),
    trash: join(profileRoot, "trash"),
    home: join(profileRoot, "home-dir"),
    legacyProfileRoots: [],
    ...options.paths,
  }
  const resources: RuntimeResources = {
    migrationsDir: join(process.cwd(), "drizzle"),
    binDir: join(profileRoot, "bin"),
    appRoot: process.cwd(),
    ...options.resources,
  }
  const host: RuntimeHost = {
    kind: "test",
    paths,
    resources,
    isPackaged: options.isPackaged ?? false,
    version: options.version ?? "0.0.0-test",
    instanceId: randomUUID(),
    // Under `ELECTRON_RUN_AS_NODE=1 electron vitest` process.execPath is Electron and
    // needs the flag to behave as Node; under plain Node the flag is not needed.
    nodeLauncher: () => {
      const env: Record<string, string> = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}
      return { command: process.execPath, env }
    },
  }
  return {
    host,
    secrets: options.secrets ?? createTestSecretStore(),
    events: options.events ?? createNodeEventSink(),
    native: options.native ?? createTestNativeOps(),
    lifecycle: options.lifecycle ?? createTestLifecycle(),
  }
}
