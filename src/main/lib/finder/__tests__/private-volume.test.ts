import { describe, expect, it } from "vitest"
import { createPrivateFinderService } from "../private-volume"
import type { PrivateDavBackend } from "../private-dav"

describe("private native volume lock lifecycle", () => {
  it("fails closed on a leftover native mount after app restart", async () => {
    const backend = { isUnlocked: () => false } as PrivateDavBackend
    const service = createPrivateFinderService({ backend, mountPoint: "/tmp/GoraPrivate", driver: {
      async inspect() { return { source: "http://127.0.0.1:1111/old-session", mountPoint: "/tmp/GoraPrivate", filesystem: "webdav" } },
      async mount() { throw new Error("owner unlock required") }, async unmount() { throw new Error("do not unmount an unknown source") },
    } })
    expect(await service.status()).toMatchObject({ state: "error", safeForBroadControl: false })
    await expect(service.prepareForLock()).rejects.toThrow(/заняты/i)
  })
  it("keeps broad control blocked when native open handles prevent unmount", async () => {
    let unlocked = true, mounted = false, busy = true, source = ""
    const backend: PrivateDavBackend = { isUnlocked: () => unlocked, list: async () => [], read: async () => new Uint8Array(), write: async () => {}, mkdir: async () => {}, move: async () => {}, remove: async () => {} }
    const service = createPrivateFinderService({ backend, mountPoint: "/tmp/GoraPrivate", driver: {
      async mount(session) { mounted = true; source = session.url.replace(/\/$/, "") },
      async inspect() { return mounted ? { source, mountPoint: "/tmp/GoraPrivate", filesystem: "webdav" } : null },
      async unmount() { if (busy) throw new Error("busy"); mounted = false },
    } })
    try {
      expect((await service.mount()).state).toBe("mounted")
      await expect(service.prepareForLock()).rejects.toThrow(/заняты/i)
      expect(await service.status()).toMatchObject({ state: "busy", safeForBroadControl: false })
      expect(unlocked).toBe(true)
      busy = false
      await service.prepareForLock(); unlocked = false
      expect(await service.status()).toMatchObject({ state: "unmounted", safeForBroadControl: true })
      await expect(service.mount()).rejects.toThrow(/откройте личное облако/i)
    } finally { busy = false; await service.prepareForLock() }
  })
})
