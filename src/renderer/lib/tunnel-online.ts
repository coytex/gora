/**
 * Ties React Query's `onlineManager` to the server link (SSH tunnel + server).
 *
 * While the link is down, queries pause (`networkMode: "online"`) instead of firing into a dead stream:
 * their cached data stays on screen, and when the link is back every paused query resumes exactly once
 * (no burst of timed-out retries). Browser `online`/`offline` events are NOT used: the Mac can be online
 * while the tunnel is down, and an `online` event must not wake the polls early.
 */
import { onlineManager } from "@tanstack/react-query"
import { getRuntimeTarget, subscribeRuntimeTarget, type RuntimeTargetStatus } from "./runtime-target"

/** True for a server target that is not reachable right now and will reconnect on its own. */
export function isServerLinkDown(target: RuntimeTargetStatus | null): boolean {
  return !!target && target.kind === "server" && (target.status === "offline" || target.status === "connecting")
}

/** Install the listener; returns the cleanup. Safe to call more than once. */
export function installTunnelOnlineManager(): () => void {
  onlineManager.setEventListener((setOnline) => {
    const apply = () => setOnline(!isServerLinkDown(getRuntimeTarget()))
    apply()
    return subscribeRuntimeTarget(apply)
  })
  return () => {
    onlineManager.setEventListener((setOnline) => {
      if (typeof window === "undefined") return () => {}
      const on = () => setOnline(true)
      const off = () => setOnline(false)
      window.addEventListener("online", on)
      window.addEventListener("offline", off)
      return () => {
        window.removeEventListener("online", on)
        window.removeEventListener("offline", off)
      }
    })
  }
}
