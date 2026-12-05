import {
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { dirname } from "node:path"

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  /** Linux only; "basic_text" means a hardcoded key, i.e. no real protection. */
  getSelectedStorageBackend?(): string
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export class SafeStorageUnavailableError extends Error {
  constructor() {
    super("Electron safeStorage encryption is unavailable")
    this.name = "SafeStorageUnavailableError"
  }
}

/**
 * True only when safeStorage offers real OS-backed encryption. On Linux the
 * "basic_text" backend encrypts with a hardcoded password and is rejected.
 */
export function isSafeStorageProtected(safeStorage: SafeStorageLike): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    return safeStorage.getSelectedStorageBackend?.() !== "basic_text"
  } catch {
    return false
  }
}

export class SafeStorageDecryptError extends Error {
  constructor(message = "Electron safeStorage could not unlock the stored value") {
    super(message)
    this.name = "SafeStorageDecryptError"
  }
}

export class SafeStorageJsonStore<T = unknown> {
  readonly #filePath: string
  readonly #safeStorage: SafeStorageLike

  constructor(options: {
    filePath: string
    safeStorage: SafeStorageLike
  }) {
    this.#filePath = options.filePath
    this.#safeStorage = options.safeStorage
  }

  get encryptionAvailable(): boolean {
    return isSafeStorageProtected(this.#safeStorage)
  }

  async load(): Promise<T | null> {
    let encrypted: Buffer
    try {
      encrypted = await readFile(this.#filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
      throw error
    }
    this.#assertEncryptionAvailable()
    try {
      return JSON.parse(this.#safeStorage.decryptString(encrypted)) as T
    } catch {
      throw new SafeStorageDecryptError()
    }
  }

  async save(value: T): Promise<void> {
    this.#assertEncryptionAvailable()
    const encrypted = this.#safeStorage.encryptString(JSON.stringify(value))
    const directory = dirname(this.#filePath)
    const temporaryPath = `${this.#filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
    await mkdir(directory, { recursive: true, mode: 0o700 })
    try {
      await writeFile(temporaryPath, encrypted, { mode: 0o600 })
      await rename(temporaryPath, this.#filePath)
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
      throw error
    }
  }

  #assertEncryptionAvailable(): void {
    if (!isSafeStorageProtected(this.#safeStorage)) {
      throw new SafeStorageUnavailableError()
    }
  }
}
