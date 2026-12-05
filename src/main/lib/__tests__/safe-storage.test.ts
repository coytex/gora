import { mkdtemp, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { afterEach, describe, expect, it } from "vitest"
import {
  SafeStorageDecryptError,
  SafeStorageJsonStore,
  SafeStorageUnavailableError,
  type SafeStorageLike,
} from "../safe-storage"

const temporaryDirectories: string[] = []

class FakeSafeStorage implements SafeStorageLike {
  constructor(private readonly available = true) {}

  isEncryptionAvailable(): boolean {
    return this.available
  }

  encryptString(value: string): Buffer {
    return Buffer.from(`encrypted:${Buffer.from(value).toString("base64")}`)
  }

  decryptString(value: Buffer): string {
    const encoded = value.toString().replace(/^encrypted:/u, "")
    return Buffer.from(encoded, "base64").toString()
  }
}

async function temporaryFile(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "gora-control-store-"))
  temporaryDirectories.push(directory)
  return join(directory, "control-state.bin")
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  )
})

describe("SafeStorageJsonStore", () => {
  it("round-trips device material without writing plaintext", async () => {
    const filePath = await temporaryFile()
    const store = new SafeStorageJsonStore<{ privateKey: string }>({
      filePath,
      safeStorage: new FakeSafeStorage(),
    })

    await store.save({ privateKey: "desktop-private-key" })

    expect((await readFile(filePath)).toString()).not.toContain(
      "desktop-private-key",
    )
    await expect(store.load()).resolves.toEqual({
      privateKey: "desktop-private-key",
    })
  })

  it("returns null before the encrypted state exists", async () => {
    const store = new SafeStorageJsonStore({
      filePath: await temporaryFile(),
      safeStorage: new FakeSafeStorage(),
    })

    await expect(store.load()).resolves.toBeNull()
  })

  it("surfaces a decrypt failure instead of crashing JSON parse", async () => {
    const filePath = await temporaryFile()
    const store = new SafeStorageJsonStore({
      filePath,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value),
        decryptString: () => {
          throw new Error("keychain identity changed")
        },
      },
    })
    const { writeFile } = await import("node:fs/promises")
    await writeFile(filePath, Buffer.from("unreadable-blob"))
    await expect(store.load()).rejects.toBeInstanceOf(SafeStorageDecryptError)
  })

  it("refuses to persist identity when safeStorage is unavailable", async () => {
    const store = new SafeStorageJsonStore({
      filePath: await temporaryFile(),
      safeStorage: new FakeSafeStorage(false),
    })

    await expect(store.save({ privateKey: "never-plaintext" })).rejects.toBeInstanceOf(
      SafeStorageUnavailableError,
    )
  })
})

describe("safeStorage backend policy", () => {
  it("rejects Linux basic_text storage as unprotected", async () => {
    const basicText = Object.assign(new FakeSafeStorage(), {
      getSelectedStorageBackend: () => "basic_text",
    })
    const store = new SafeStorageJsonStore({
      filePath: await temporaryFile(),
      safeStorage: basicText,
    })
    expect(store.encryptionAvailable).toBe(false)
    await expect(store.save({ secret: true })).rejects.toBeInstanceOf(
      SafeStorageUnavailableError,
    )
    const keyring = Object.assign(new FakeSafeStorage(), {
      getSelectedStorageBackend: () => "gnome_libsecret",
    })
    expect(
      new SafeStorageJsonStore({
        filePath: await temporaryFile(),
        safeStorage: keyring,
      }).encryptionAvailable,
    ).toBe(true)
  })
})
