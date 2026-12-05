import {
  SafeStorageJsonStore,
  type SafeStorageLike,
} from "../safe-storage"

export interface BoardRemoteCredential {
  bearerToken?: string
  accessToken?: string
}

type StoredBoardRemoteCredentials = Record<string, BoardRemoteCredential>

/**
 * Encrypted per-board credentials. Writes are serialized through one queue so
 * concurrent load-modify-save cycles cannot drop each other's changes, and the
 * decrypted map is cached in main-process memory so a sync does not decrypt
 * the file on every request.
 */
export class BoardRemoteCredentialStore {
  readonly #store: SafeStorageJsonStore<StoredBoardRemoteCredentials>
  #cache: Promise<StoredBoardRemoteCredentials> | null = null
  #queue: Promise<void> = Promise.resolve()

  constructor(options: {
    filePath: string
    safeStorage: SafeStorageLike
  }) {
    this.#store = new SafeStorageJsonStore(options)
  }

  get encryptionAvailable(): boolean {
    return this.#store.encryptionAvailable
  }

  async get(boardId: string): Promise<BoardRemoteCredential | null> {
    await this.#queue
    const credentials = await this.#load()
    const credential = credentials[boardId]
    return credential ? { ...credential } : null
  }

  async set(boardId: string, credential: BoardRemoteCredential): Promise<void> {
    await this.update(boardId, () => credential)
  }

  /**
   * Atomically reads and replaces one board's credential. Returning null
   * removes it.
   */
  async update(
    boardId: string,
    updater: (
      current: BoardRemoteCredential | null,
    ) => BoardRemoteCredential | null,
  ): Promise<void> {
    await this.#enqueue(async () => {
      const credentials = await this.#load()
      const current = credentials[boardId]
      const next = updater(current ? { ...current } : null)
      if (!next && !current) return
      const updated = { ...credentials }
      if (next) updated[boardId] = { ...next }
      else delete updated[boardId]
      await this.#store.save(updated)
      this.#cache = Promise.resolve(updated)
    })
  }

  async clear(boardId: string): Promise<void> {
    await this.update(boardId, () => null)
  }

  #load(): Promise<StoredBoardRemoteCredentials> {
    const loading = this.#cache ?? this.#store.load().then((stored) => stored ?? {})
    this.#cache = loading
    // A failed load (e.g. decrypt error) is retried on the next call.
    loading.catch(() => {
      if (this.#cache === loading) this.#cache = null
    })
    return loading
  }

  #enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(operation)
    this.#queue = run.catch(() => undefined)
    return run
  }
}
