import { QueryClient } from "@tanstack/react-query"
import { onlineManager } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import { applyRuntimeTargetStatus, resetRuntimeTargetForTests, type RuntimeTargetStatus } from "../runtime-target"
import { installTunnelOnlineManager, isServerLinkDown } from "../tunnel-online"

function status(s: string): RuntimeTargetStatus {
  return { kind: "server", serverId: "s", profileId: "p", status: s, tunnel: null } as unknown as RuntimeTargetStatus
}

afterEach(() => resetRuntimeTargetForTests())

describe("isServerLinkDown", () => {
  it("is down only for an unreachable or connecting server", () => {
    expect(isServerLinkDown(null)).toBe(false)
    expect(isServerLinkDown({ kind: "local", status: "local" } as unknown as RuntimeTargetStatus)).toBe(false)
    expect(isServerLinkDown(status("connected"))).toBe(false)
    expect(isServerLinkDown(status("unauthenticated"))).toBe(false)
    expect(isServerLinkDown(status("offline"))).toBe(true)
    expect(isServerLinkDown(status("connecting"))).toBe(true)
  })
})

describe("installTunnelOnlineManager", () => {
  it("pauses queries while the link is down and resumes each exactly once", async () => {
    applyRuntimeTargetStatus(status("connected"))
    const uninstall = installTunnelOnlineManager()
    try {
      const client = new QueryClient({ defaultOptions: { queries: { networkMode: "online", retry: false } } })
      client.mount() // the provider mounts it: this is what resumes paused queries when onlineManager flips
      const fn = vi.fn(async () => "ok")
      const observer = client.fetchQuery({ queryKey: ["a"], queryFn: fn })
      await observer
      fn.mockClear()

      applyRuntimeTargetStatus(status("offline"))
      expect(onlineManager.isOnline()).toBe(false)
      const paused = client.fetchQuery({ queryKey: ["b"], queryFn: fn })
      void client.fetchQuery({ queryKey: ["b"], queryFn: fn })
      await new Promise((r) => setTimeout(r, 20))
      expect(fn).not.toHaveBeenCalled()

      applyRuntimeTargetStatus(status("connected"))
      expect(onlineManager.isOnline()).toBe(true)
      await paused
      expect(fn).toHaveBeenCalledTimes(1)
    } finally {
      uninstall()
    }
  })
})
