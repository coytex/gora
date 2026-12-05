/**
 * Parsers and small helpers for `xcrun simctl`. Pure functions: the Mac service (service.ts) feeds them what simctl printed, the tests
 * feed them samples of the documented `simctl list -j` format.
 */
import { createHash } from "node:crypto"
import type { IosDeviceInfo, IosRuntimeInfo } from "../../../shared/executor-protocol"

type Json = Record<string, unknown>
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {})
const str = (value: unknown): string => (typeof value === "string" ? value : "")

const STATES = ["Booted", "Shutdown", "Booting", "ShuttingDown", "Creating"] as const

/** `simctl list -j`: { runtimes: [...], devices: { "<runtime id>": [...] }, devicetypes, pairs }. Only iOS runtimes and their devices are kept. */
export function parseSimctlList(text: string): { runtimes: IosRuntimeInfo[]; devices: IosDeviceInfo[] } {
  const root = obj(JSON.parse(text))
  const runtimes: IosRuntimeInfo[] = []
  for (const raw of Array.isArray(root.runtimes) ? root.runtimes : []) {
    const r = obj(raw)
    const identifier = str(r.identifier)
    if (!/\.iOS-/.test(identifier) && str(r.platform) !== "iOS") continue
    runtimes.push({ identifier, name: str(r.name) || identifier, version: str(r.version), platform: "iOS", available: r.isAvailable !== false && !str(r.availabilityError) })
  }
  const byId = new Map(runtimes.map((r) => [r.identifier, r]))
  const devices: IosDeviceInfo[] = []
  for (const [runtimeId, list] of Object.entries(obj(root.devices))) {
    if (!/\.iOS-/.test(runtimeId)) continue
    const runtime = byId.get(runtimeId)
    for (const raw of Array.isArray(list) ? list : []) {
      const d = obj(raw)
      const udid = str(d.udid)
      if (!/^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/.test(udid)) continue
      const state = (STATES as readonly string[]).includes(str(d.state)) ? (str(d.state) as IosDeviceInfo["state"]) : "Unknown"
      const type = str(d.deviceTypeIdentifier)
      const name = str(d.name) || udid
      devices.push({
        udid, name, state, runtime: runtimeId, runtimeName: runtime?.name ?? runtimeId.split(".").pop() ?? runtimeId,
        available: d.isAvailable !== false && !str(d.availabilityError) && (runtime?.available ?? true),
        ...(type ? { deviceTypeIdentifier: type } : {}),
        isIphone: /iphone/i.test(type) || /^iphone/i.test(name),
      })
    }
  }
  // Booted first, then iPhones, then newest runtime, then name.
  devices.sort((a, b) => Number(b.state === "Booted") - Number(a.state === "Booted") || Number(b.isIphone) - Number(a.isIphone) || b.runtime.localeCompare(a.runtime) || a.name.localeCompare(b.name))
  return { runtimes, devices }
}

/** The pixel size of a PNG from its header; null when it is not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(16), height = view.getUint32(20)
  return width > 0 && height > 0 && width < 20000 && height < 20000 ? { width, height } : null
}

export const frameHash = (bytes: Uint8Array): string => createHash("sha1").update(bytes).digest("hex").slice(0, 20)

/**
 * Pixels of a screenshot to the points idb and the Simulator window use. iPads and phones up to 1000 px wide are 2x, wider phones 3x
 * (every iPhone since the Plus models); the answer is a heuristic, which is why status reports it and a bad guess shows in a screenshot.
 */
export function pointScale(device: Pick<IosDeviceInfo, "isIphone"> | undefined, pixelWidth: number): number {
  if (device && !device.isIphone) return 2
  return pixelWidth >= 1000 ? 3 : pixelWidth >= 500 ? 2 : 1
}

/** `simctl launch` prints "<bundle id>: <pid>". */
export function parseLaunchPid(stdout: string): number | null {
  const match = /:\s*(\d{1,10})\s*$/m.exec(stdout)
  return match ? Number(match[1]) : null
}

/** The first meaningful line of simctl's stderr, for the short message. simctl prefixes lines with "An error was encountered ...". */
export function simctlMessage(stderr: string): string {
  const lines = stderr.split("\n").map((line) => line.trim()).filter(Boolean)
  const detail = lines.find((line) => !/^(an error was encountered|invalid device|xcrun: error: unable to find utility)/i.test(line) && !/^domain=|^an error was encountered/i.test(line)) ?? lines[0] ?? ""
  return detail.replace(/\/Users\/[^/\s]+/g, "~").slice(0, 200)
}

/** `simctl openurl` takes a web address or an app's own scheme; a local file, data or script address is refused. */
export function isOpenableUrl(url: string): boolean {
  if (/[\s\0]/.test(url)) return false
  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)
  return !!match && !["file", "data", "javascript", "about", "blob"].includes(match[1]!.toLowerCase())
}

/** A bounded `log` predicate from fixed pieces: the bundle id (charset-checked by the schema) and the app's executable name. */
export function logPredicate(bundleId: string | undefined, executable: string | undefined): string | undefined {
  if (!bundleId) return undefined
  const parts = [`subsystem == "${bundleId}"`]
  if (executable && /^[A-Za-z0-9 ._+-]{1,80}$/.test(executable)) parts.push(`processImagePath ENDSWITH "/${executable}"`)
  return parts.join(" OR ")
}

/** The newest `lines` log lines that contain `filter` (case-insensitive); the compact style's two header lines are dropped. */
export function tailLog(text: string, lines: number, filter?: string): string[] {
  const needle = filter?.toLowerCase()
  const all = text.split("\n").filter((line) => line.trim() && !/^Filtering the log data|^Timestamp\s+Ty\s+Process/.test(line))
  const kept = needle ? all.filter((line) => line.toLowerCase().includes(needle)) : all
  return kept.slice(-lines)
}
