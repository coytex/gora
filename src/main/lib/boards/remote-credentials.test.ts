import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { SafeStorageLike } from "../safe-storage"
import { BoardRemoteCredentialStore } from "./remote-credentials"

const directories: string[] = []

class FakeSafeStorage implements SafeStorageLike {
  constructor(private readonly available = true) {}

  isEncryptionAvailable(): boolean {
    return this.available
  }

  encryptString(value: string): Buffer {
    return Buffer.from(`encrypted:${Buffer.from(value).toString("base64")}`)
  }

  decryptString(value: Buffer): string {
    return Buffer.from(value.toString().replace(/^encrypted:/u, ""), "base64").toString()
  }
}

async function createStore(available = true) {
  const directory = await mkdtemp(join(tmpdir(), "gora-board-credentials-"))
  directories.push(directory)
  return {
    filePath: join(directory, "credentials.bin"),
    store: new BoardRemoteCredentialStore({
      filePath: join(directory, "credentials.bin"),
      safeStorage: new FakeSafeStorage(available),
    }),
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, {
    recursive: true, force: true,
  })))
})

describe("BoardRemoteCredentialStore", () => {
  it("encrypts credentials per local board and clears only that board", async () => {
    const { filePath, store } = await createStore()
    await store.set("local-a", { bearerToken: "bearer-secret", accessToken: "access-secret" })
    await store.set("local-b", { bearerToken: "other-secret" })

    expect((await readFile(filePath)).toString()).not.toContain("bearer-secret")
    expect(await store.get("local-a")).toEqual({
      bearerToken: "bearer-secret", accessToken: "access-secret",
    })
    await store.clear("local-a")
    expect(await store.get("local-a")).toBeNull()
    expect(await store.get("local-b")).toEqual({ bearerToken: "other-secret" })
  })

  it("does not persist credentials without encryption", async () => {
    const { store } = await createStore(false)
    await expect(store.set("local-a", { bearerToken: "never-plaintext" })).rejects.toThrow(
      "Electron safeStorage encryption is unavailable",
    )
  })

  it("serializes concurrent writes and serves reads from a decrypted cache", async () => {
    const { filePath } = await createStore()
    const safeStorage = new FakeSafeStorage()
    let decrypts = 0
    const counting: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (value) => safeStorage.encryptString(value),
      decryptString: (value) => {
        decrypts += 1
        return safeStorage.decryptString(value)
      },
    }
    const writer = new BoardRemoteCredentialStore({ filePath, safeStorage: counting })
    await Promise.all([
      writer.set("local-a", { bearerToken: "a" }),
      writer.set("local-b", { bearerToken: "b" }),
      writer.update("local-a", (current) => ({ ...current, accessToken: "x" })),
    ])
    const reader = new BoardRemoteCredentialStore({ filePath, safeStorage: counting })
    decrypts = 0
    expect(await reader.get("local-a")).toEqual({ bearerToken: "a", accessToken: "x" })
    expect(await reader.get("local-b")).toEqual({ bearerToken: "b" })
    expect(await reader.get("local-a")).toEqual({ bearerToken: "a", accessToken: "x" })
    expect(decrypts).toBe(1)
  })
})
