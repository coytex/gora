import { useSyncExternalStore } from "react"
import { phoneRegistryVersion, subscribePhoneRegistry } from "./phone-registry"

/** Re-renders when an area registers something after the shell has mounted (lazy chunks, tests). */
export function usePhoneRegistry(): number {
  return useSyncExternalStore(subscribePhoneRegistry, phoneRegistryVersion, phoneRegistryVersion)
}
