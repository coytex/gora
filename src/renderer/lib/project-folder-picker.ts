import { getRuntimeTarget, isProfileFenced } from "./runtime-target"
import { translate } from "./i18n"

export interface ServerDirectoryRequest { id: string; profileKey: string }
let request: ServerDirectoryRequest | null = null
let resolveRequest: ((path: string | null) => void) | null = null
const listeners = new Set<() => void>()
export const getServerDirectoryRequest = () => request
export function subscribeServerDirectoryRequest(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
function notify() { for (const listener of listeners) listener() }
export function settleServerDirectoryRequest(id: string, path: string | null): boolean {
  if (request?.id !== id) return false
  const resolve = resolveRequest
  request = null; resolveRequest = null; notify(); resolve?.(path)
  return true
}
function profile() {
  const target = getRuntimeTarget()
  if (!target) throw new Error(translate("core.folderPicker.waitForProfile"))
  if (isProfileFenced(target)) throw new Error(translate("core.folderPicker.profileMoved"))
  if (target.kind === "local") return null
  if (target.status !== "connected") throw new Error(translate("core.folderPicker.waitForServer"))
  return `${target.serverId}/${target.profileId}`
}
/** The server never receives a Mac path; selecting/cancelling does not create a project. */
export async function openRuntimeProjectFolder<T>(open: (input?: { path: string }) => Promise<T>): Promise<T | null> {
  const key = profile()
  if (key === null) return open()
  if (request) throw new Error(translate("core.folderPicker.alreadyOpen"))
  const selected = await new Promise<string | null>((resolve) => {
    request = { id: crypto.randomUUID(), profileKey: key }; resolveRequest = resolve; notify()
  })
  if (selected === null) return null
  if (profile() !== key) throw new Error(translate("core.folderPicker.profileChanged"))
  return open({ path: selected })
}
