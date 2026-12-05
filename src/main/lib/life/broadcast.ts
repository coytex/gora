import { getRuntime } from "../../runtime"

export type LifeDomain =
  | "diary"
  | "habits"
  | "memory"
  | "people"
  | "goals"

export function broadcastLifeChanged(domain: LifeDomain, action?: string) {
  const payload = { domain, action: action ?? "changed", at: Date.now() }
  getRuntime().events.publish("life:changed", payload)
}
