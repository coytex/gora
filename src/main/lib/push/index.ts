/**
 * UnifiedPush on the server: the endpoints phones registered (one per device, in the profile's key/value store, no table),
 * which devices are subscribed to `waiting.onChange` right now, and the watcher that wakes the others when something new waits.
 */
import { getJson, setJson } from "../db/kv"
import { listWaiting, waitingEvents } from "../waiting"
import { NewItemDetector, WakeDispatcher, type WakeTarget } from "./dispatcher"
import { pushAllowsPrivate, sendWake, type WakeResult } from "./wake"

const KEY = "push.endpoints"
type Store = Record<string, { endpoint: string; at: number }>

const load = (): Store => getJson<Store>(KEY) ?? {}

export function registerEndpoint(deviceId: string, endpoint: string, now = Date.now()): void {
  const store = load()
  store[deviceId] = { endpoint, at: now }
  setJson(KEY, store)
}

export function unregisterEndpoint(deviceId: string): boolean {
  const store = load()
  if (!store[deviceId]) return false
  delete store[deviceId]
  setJson(KEY, store)
  return true
}

export const hasEndpoint = (deviceId: string): boolean => Boolean(load()[deviceId])
export const listTargets = (): WakeTarget[] => Object.entries(load()).map(([deviceId, value]) => ({ deviceId, endpoint: value.endpoint }))

const live = new Map<string, number>()

/** The device subscribed to `waiting.onChange`; call the returned function when the subscription ends. */
export function markLive(deviceId: string): () => void {
  live.set(deviceId, (live.get(deviceId) ?? 0) + 1)
  let done = false
  return () => {
    if (done) return
    done = true
    const left = (live.get(deviceId) ?? 1) - 1
    if (left <= 0) live.delete(deviceId)
    else live.set(deviceId, left)
  }
}
export const isLive = (deviceId: string): boolean => (live.get(deviceId) ?? 0) > 0

let mayWake: (deviceId: string) => boolean = () => true

/**
 * One content-free wake-up for every registered phone that is not connected now: for news that is not a waiting item
 * (an automation finished). The phone then reads what is new itself. A revoked device's endpoint is dropped.
 */
export async function wakeDevices(send: (endpoint: string) => Promise<WakeResult> = (endpoint) => sendWake(endpoint, { allowPrivate: pushAllowsPrivate() })): Promise<number> {
  const targets = listTargets().filter((target) => {
    if (mayWake(target.deviceId)) return true
    unregisterEndpoint(target.deviceId)
    return false
  }).filter((target) => !isLive(target.deviceId))
  await Promise.all(targets.map(async (target) => {
    if ((await send(target.endpoint)) === "gone") unregisterEndpoint(target.deviceId)
  }))
  return targets.length
}

let stopWatch: (() => void) | null = null
let pokeWatch: (() => void) | null = null

/** A phone just registered: take the baseline now, so the first thing that starts waiting afterwards counts as news. */
export const pokeWaitingPush = (): void => pokeWatch?.()

/**
 * Starts the watcher (server only). `isActive` says whether a device may still be woken (not revoked); the endpoint of a
 * revoked device is dropped.
 */
export function startWaitingPush(isActive: (deviceId: string) => boolean): void {
  if (stopWatch) return
  mayWake = isActive
  const detector = new NewItemDetector()
  const dispatcher = new WakeDispatcher({
    targets: () =>
      listTargets().filter((target) => {
        if (isActive(target.deviceId)) return true
        unregisterEndpoint(target.deviceId)
        return false
      }),
    isLive,
    send: (endpoint) => sendWake(endpoint, { allowPrivate: pushAllowsPrivate() }),
    drop: (deviceId) => void unregisterEndpoint(deviceId),
  })
  let busy = false
  let again = false
  const check = async (): Promise<void> => {
    if (busy) {
      again = true
      return
    }
    busy = true
    try {
      do {
        again = false
        if (listTargets().length === 0) {
          detector.reset()
          break
        }
        const list = await listWaiting(() => true)
        if (detector.observe(list.items.map((item) => item.id))) dispatcher.request()
      } while (again)
    } catch {
      /* the next change tries again */
    } finally {
      busy = false
    }
  }
  const listener = () => void check()
  waitingEvents.on("changed", listener)
  // A safety net for changes that raised no event, and the baseline after a registration
  const timer = setInterval(listener, 60_000)
  timer.unref?.()
  pokeWatch = listener
  stopWatch = () => {
    waitingEvents.off("changed", listener)
    clearInterval(timer)
    pokeWatch = null
    dispatcher.stop()
    stopWatch = null
  }
}

export const stopWaitingPush = (): void => stopWatch?.()
