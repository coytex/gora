/**
 * Detects a change of the Mac's network (interface up/down, new address, Wi-Fi switch) without any native
 * module: it polls `os.networkInterfaces()` and reports when the set of external IPv4/IPv6 addresses differs
 * from the previous poll. Electron has no network-change event for the main process; `net.online` only flips
 * for a complete loss. A change while ssh is up usually means its TCP session is dead or about to be.
 */
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os"

export const NETWORK_WATCH_INTERVAL_MS = 2_000

/** A stable signature of the usable addresses: external, non-link-local, sorted. */
export function networkSignature(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string {
  const parts: string[] = []
  for (const [name, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      if (info.internal) continue
      if (info.family === "IPv6" && info.address.toLowerCase().startsWith("fe80")) continue
      if (info.family === "IPv4" && info.address.startsWith("169.254.")) continue
      parts.push(`${name}=${info.address}`)
    }
  }
  return parts.sort().join(",")
}

export interface NetworkWatcher {
  stop(): void
}

export function watchNetwork(options: {
  onChange: (next: string, previous: string) => void
  read?: () => string
  intervalMs?: number
}): NetworkWatcher {
  const read = options.read ?? (() => networkSignature())
  let last = read()
  const timer = setInterval(() => {
    let next: string
    try {
      next = read()
    } catch {
      return
    }
    if (next === last) return
    const previous = last
    last = next
    options.onChange(next, previous)
  }, options.intervalMs ?? NETWORK_WATCH_INTERVAL_MS)
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}
