import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  applyRuntimeTargetStatus,
  createRuntimeTargetTransport,
  getProfileKey,
  getRuntimeTargetSnapshot,
  isServerTargetBlocked,
  loadRuntimeTarget,
  LOCAL_PROFILE_KEY,
  onProfileKeyChanged,
  profileKeyOf,
  resetRuntimeTargetForTests,
  subscribeRuntimeTarget,
  type RuntimeTargetStatus,
  type RuntimeTargetTransport,
} from "../runtime-target"

const localStatus: RuntimeTargetStatus = {
  kind: "local",
  serverId: null,
  profileId: null,
  deviceId: null,
  baseUrl: null,
  sshHost: null,
  protocolVersion: 1,
  status: "local",
  lastError: null,
  tunnel: null,
  restartRequired: false,
  configured: { kind: "local" },
}

function serverStatus(status: RuntimeTargetStatus["status"], overrides: Partial<RuntimeTargetStatus> = {}): RuntimeTargetStatus {
  return {
    kind: "server",
    serverId: "srv-1",
    profileId: "prof-1",
    deviceId: "dev-1",
    baseUrl: "http://127.0.0.1:4820",
    sshHost: "gora.example",
    protocolVersion: 1,
    status,
    lastError: status === "offline" ? "ECONNREFUSED" : null,
    tunnel: null,
    restartRequired: false,
    configured: {
      kind: "server",
      serverId: "srv-1",
      profileId: "prof-1",
      deviceId: "dev-1",
      baseUrl: "http://127.0.0.1:4820",
      protocolVersion: 1,
    },
    ...overrides,
  }
}

function fakeTransport(initial: RuntimeTargetStatus) {
  const handlers: Array<{ onData: (s: RuntimeTargetStatus) => void; onError: (e: unknown) => void }> = []
  const transport: RuntimeTargetTransport = {
    getTarget: vi.fn(async () => initial),
    onTargetChanged: vi.fn((h) => {
      handlers.push(h)
      return () => {
        const index = handlers.indexOf(h)
        if (index >= 0) handlers.splice(index, 1)
      }
    }),
  }
  return {
    transport,
    emit: (status: RuntimeTargetStatus) => handlers.forEach((h) => h.onData(status)),
    fail: (error: unknown) => [...handlers].forEach((h) => h.onError(error)),
    handlerCount: () => handlers.length,
  }
}

beforeEach(() => {
  resetRuntimeTargetForTests()
  vi.useFakeTimers()
})
afterEach(() => {
  resetRuntimeTargetForTests()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("profile key", () => {
  it("is 'local' for the local runtime and serverId/profileId for a server", () => {
    expect(profileKeyOf(localStatus)).toBe(LOCAL_PROFILE_KEY)
    expect(profileKeyOf(serverStatus("connected"))).toBe("srv-1/prof-1")
    expect(profileKeyOf(serverStatus("offline"))).toBe("srv-1/prof-1")
  })

  it("falls back to 'local' only under vitest before the target is loaded", () => {
    expect(getRuntimeTargetSnapshot().profileKey).toBeNull()
    expect(getProfileKey()).toBe(LOCAL_PROFILE_KEY)
    vi.stubEnv("VITEST", "")
    expect(() => getProfileKey()).toThrow(/before loadRuntimeTarget/)
  })

  it("never guesses: a server status yields the server profile key", async () => {
    const { transport } = fakeTransport(serverStatus("offline"))
    await loadRuntimeTarget(transport)
    expect(getProfileKey()).toBe("srv-1/prof-1")
  })
})

describe("gate predicate", () => {
  it("blocks a server target unless connected and never blocks local", () => {
    expect(isServerTargetBlocked(null)).toBe(true)
    expect(isServerTargetBlocked(localStatus)).toBe(false)
    expect(isServerTargetBlocked(serverStatus("connecting"))).toBe(true)
    expect(isServerTargetBlocked(serverStatus("offline"))).toBe(true)
    expect(isServerTargetBlocked(serverStatus("unauthenticated"))).toBe(true)
    expect(isServerTargetBlocked(serverStatus("version-mismatch"))).toBe(true)
    expect(isServerTargetBlocked(serverStatus("connected"))).toBe(false)
  })
})

describe("loadRuntimeTarget", () => {
  it("resolves the target once, then follows status changes", async () => {
    const fake = fakeTransport(serverStatus("connecting"))
    const listener = vi.fn()
    subscribeRuntimeTarget(listener)

    const status = await loadRuntimeTarget(fake.transport)
    expect(status.status).toBe("connecting")
    expect(fake.transport.getTarget).toHaveBeenCalledTimes(1)
    expect(fake.handlerCount()).toBe(1)
    expect(getRuntimeTargetSnapshot()).toMatchObject({ profileKey: "srv-1/prof-1", connectedOnce: false, loadError: null })

    fake.emit(serverStatus("connected"))
    expect(getRuntimeTargetSnapshot()).toMatchObject({ connectedOnce: true })
    expect(getRuntimeTargetSnapshot().target?.status).toBe("connected")

    // A later outage keeps connectedOnce (the app overlays instead of unmounting)
    fake.emit(serverStatus("offline"))
    expect(getRuntimeTargetSnapshot()).toMatchObject({ connectedOnce: true })
    expect(getRuntimeTargetSnapshot().target?.status).toBe("offline")
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it("marks the local runtime as connected immediately", async () => {
    const fake = fakeTransport(localStatus)
    await loadRuntimeTarget(fake.transport)
    expect(getRuntimeTargetSnapshot()).toMatchObject({ profileKey: "local", connectedOnce: true })
  })

  it("records the failure and rejects when the main process cannot be asked", async () => {
    const transport: RuntimeTargetTransport = {
      getTarget: vi.fn(async () => {
        throw new Error("ipc unavailable")
      }),
      onTargetChanged: vi.fn(() => () => {}),
    }
    await expect(loadRuntimeTarget(transport)).rejects.toThrow("ipc unavailable")
    expect(getRuntimeTargetSnapshot()).toMatchObject({ target: null, profileKey: null, loadError: "ipc unavailable" })
    expect(transport.onTargetChanged).not.toHaveBeenCalled()
    // Nothing is assumed about the profile.
    vi.stubEnv("VITEST", "")
    expect(() => getProfileKey()).toThrow()
  })

  it("resubscribes with backoff after the subscription errors", async () => {
    const fake = fakeTransport(serverStatus("connected"))
    await loadRuntimeTarget(fake.transport)
    expect(fake.transport.onTargetChanged).toHaveBeenCalledTimes(1)

    fake.fail(new Error("ipc torn down"))
    expect(fake.transport.onTargetChanged).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fake.transport.onTargetChanged).toHaveBeenCalledTimes(2)

    fake.fail(new Error("again"))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fake.transport.onTargetChanged).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fake.transport.onTargetChanged).toHaveBeenCalledTimes(3)

    fake.emit(serverStatus("offline"))
    expect(getRuntimeTargetSnapshot().target?.status).toBe("offline")
  })

  it("does not subscribe twice when loaded again", async () => {
    const fake = fakeTransport(localStatus)
    await loadRuntimeTarget(fake.transport)
    await loadRuntimeTarget(fake.transport)
    expect(fake.handlerCount()).toBe(1)
  })
})

describe("profile change", () => {
  it("notifies profile listeners only when the profile key changes", () => {
    const listener = vi.fn()
    onProfileKeyChanged(listener)

    applyRuntimeTargetStatus(serverStatus("connecting"))
    expect(listener).not.toHaveBeenCalled() // first resolution is not a change

    applyRuntimeTargetStatus(serverStatus("connected"))
    applyRuntimeTargetStatus(serverStatus("offline"))
    expect(listener).not.toHaveBeenCalled() // status changes keep the profile

    applyRuntimeTargetStatus(localStatus)
    expect(listener).toHaveBeenCalledWith("local", "srv-1/prof-1")
    expect(getProfileKey()).toBe("local")

    applyRuntimeTargetStatus(serverStatus("connected", { serverId: "srv-2", profileId: "p" }))
    expect(listener).toHaveBeenLastCalledWith("srv-2/p", "local")
  })
})

describe("createRuntimeTargetTransport", () => {
  it("maps the tRPC client's query and subscription", async () => {
    const unsubscribe = vi.fn()
    const subscribe = vi.fn(() => ({ unsubscribe }))
    const client = {
      runtimeTarget: {
        getTarget: { query: vi.fn(async () => localStatus) },
        onTargetChanged: { subscribe },
      },
    }
    const transport = createRuntimeTargetTransport(client)
    expect(await transport.getTarget()).toBe(localStatus)
    const handlers = { onData: vi.fn(), onError: vi.fn() }
    const stop = transport.onTargetChanged(handlers)
    expect(subscribe).toHaveBeenCalledWith(undefined, handlers)
    stop()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
