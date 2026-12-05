import { CycleA } from "./cycle-a"

export const load = () => fetch("/api/items")

export function CycleB() {
  return <CycleA />
}
