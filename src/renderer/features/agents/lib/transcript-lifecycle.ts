/**
 * Wiring of the transcript cache to the app: which database it uses, how its two calls reach the server, and when
 * it is wiped.
 *
 *   storage   IndexedDB `gora-transcripts:<profile key>` in the app's own profile (see transcript-cache.ts)
 *   wiped     sign-out / server disconnect / server removed (`clearTranscriptCache`), a profile change in this
 *             process, and at launch every cache of a profile other than the one now active
 *   never     another profile's data is read; a cache of a server this user no longer uses does not survive launch
 */
import { trpcClient } from "../../../lib/trpc"
import { getProfileKey, getRuntimeTarget, onProfileKeyChanged, subscribeRuntimeTarget } from "../../../lib/runtime-target"
import {
  createIdbBackend,
  createMemoryBackend,
  deleteIdbDatabase,
  PersistentTranscriptCache,
  transcriptDbName,
} from "./transcript-cache"
import { setFullTranscriptListener } from "./run-replay"
import { clearTranscriptMemory, noteFullTranscript, type TranscriptClient } from "./transcript-store"

const DB_PREFIX = "gora-transcripts:"

let disk: PersistentTranscriptCache | null | undefined
let diskProfile: string | null = null

function indexedDbFactory(): IDBFactory | null {
  try {
    return typeof indexedDB === "undefined" ? null : indexedDB
  } catch {
    return null
  }
}

/** The cache of the active profile; null when this window has no IndexedDB (nothing is persisted then). */
export function getTranscriptDisk(): PersistentTranscriptCache | null {
  let profile: string
  try {
    profile = getProfileKey()
  } catch {
    return null
  }
  if (disk !== undefined && diskProfile === profile) return disk
  const factory = indexedDbFactory()
  diskProfile = profile
  disk = factory ? new PersistentTranscriptCache(createIdbBackend(factory, transcriptDbName(profile))) : null
  return disk
}

/** Tests: use this cache instead of IndexedDB. */
export function setTranscriptDiskForTests(next: PersistentTranscriptCache | null | undefined): void {
  disk = next
  diskProfile = next === undefined ? null : (() => { try { return getProfileKey() } catch { return null } })()
}

export function memoryTranscriptDisk(): PersistentTranscriptCache {
  return new PersistentTranscriptCache(createMemoryBackend())
}

/** Delete every transcript cache database except `keep`'s (a profile this window is not showing). */
export async function sweepOtherTranscriptCaches(keepProfile: string): Promise<number> {
  const factory = indexedDbFactory()
  if (!factory || typeof factory.databases !== "function") return 0
  let names: string[] = []
  try {
    names = (await factory.databases()).map((db) => db.name ?? "").filter((name) => name.startsWith(DB_PREFIX))
  } catch {
    return 0
  }
  const keep = transcriptDbName(keepProfile)
  let removed = 0
  for (const name of names) {
    if (name !== keep && (await deleteIdbDatabase(factory, name))) removed += 1
  }
  return removed
}

/**
 * Wipe the saved transcripts of the active profile, in memory and on disk. Call it on sign-out and when a
 * server is disconnected or removed. Never throws.
 */
export async function clearTranscriptCache(): Promise<void> {
  clearTranscriptMemory()
  try {
    await getTranscriptDisk()?.clear()
  } catch {
    /* nothing more can be done: the next launch sweeps the database anyway */
  }
}

let installed = false

/** Tests: allow `installTranscriptLifecycle` to run again after the runtime target was reset. */
export function resetTranscriptLifecycleForTests(): void {
  installed = false
}

/** Once per window, after the runtime target is known: sweep other profiles' caches and follow profile changes. */
export function installTranscriptLifecycle(): void {
  if (installed) return
  installed = true
  setFullTranscriptListener((subChatId, messages, revision) => noteFullTranscript({ subChatId, messages, revision }))
  try {
    void sweepOtherTranscriptCaches(getProfileKey())
  } catch {
    /* profile not known: nothing to sweep against */
  }
  // The server no longer accepts this device (signed out, token revoked): what it showed must not stay on disk.
  let wasUnauthenticated = false
  subscribeRuntimeTarget(() => {
    const target = getRuntimeTarget()
    const unauthenticated = target?.kind === "server" && target.status === "unauthenticated"
    if (unauthenticated && !wasUnauthenticated) void clearTranscriptCache()
    wasUnauthenticated = unauthenticated
  })
  onProfileKeyChanged((next, previous) => {
    clearTranscriptMemory()
    // This window holds the old database open: release it first, or the delete stays pending behind it.
    disk?.close()
    const factory = indexedDbFactory()
    if (factory && previous) void deleteIdbDatabase(factory, transcriptDbName(previous))
    void sweepOtherTranscriptCaches(next)
    disk = undefined
    diskProfile = null
  })
}

type Procedures = {
  chats: {
    getSubChatMessages: { query: (input: { subChatId: string; knownRevision?: number }) => Promise<{ subChatId: string; revision: number; messages: string | null } | null> }
    getSubChatMessagesPage: {
      query: (input: { id: string; before?: number; limit: number; maxBytes?: number }) => Promise<{ messages: Record<string, unknown>[]; start: number; total: number; hasMore: boolean; revision: number } | null>
    }
  }
}

/** The loader's two calls over the app's tRPC client. */
export function createTranscriptClient(): TranscriptClient {
  const chats = (trpcClient as unknown as Procedures).chats
  return {
    getMessages: (input) => chats.getSubChatMessages.query(input),
    getPage: (input) => chats.getSubChatMessagesPage.query(input),
  }
}
