/**
 * The iOS half of the `mobile_*` tools (platform "ios"): the same tool names, routed to the owner's paired Mac through the executor
 * (`ios.exec`, scope «iOS-симулятор»). Same project scoping and the same redaction as the Android half; screenshots are stored as files
 * and the agent gets a path. Nothing here runs on the Linux server except zipping the project's own build.
 */
import { randomBytes } from "node:crypto"
import { mkdtemp, open, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  IOS_ERROR_HINTS, IOS_UPLOAD_PIECE_BYTES, type IosDeviceInfo, type IosErrorCode, type IosExecArgs, type IosExecOutcome, type IosKey,
} from "../../../shared/executor-protocol"
import { redactSecrets } from "../../../server/mac-executor/activity-log"
import type { MobileKey } from "../../../shared/mobile-preview"
import { findIosBuild, IosBuildError, packIosApp } from "./ios-build"

export interface IosToolContext {
  parent: { runId?: string; subChatId?: string; chatId: string }
  provider?: string
  signal?: AbortSignal
}

/** Carries one typed action to the owner's Mac and back. The production one is the capability service. */
export interface IosTransport {
  exec(context: IosToolContext, args: IosExecArgs): Promise<IosExecOutcome>
  /** A connected Mac that runs macOS with ios.exec exists. */
  available(): boolean
}

let configured: IosTransport | null = null
export const configureIosTransport = (transport: IosTransport | null): void => { configured = transport }
export const getIosTransport = (): IosTransport | null => configured
export const iosAvailable = (): boolean => { try { return configured?.available() === true } catch { return false } }

export type IosToolResult = { ok: true; [key: string]: unknown } | { ok: false; code: string; error: string; [key: string]: unknown }

/** Codes after which the web preview in iPhone frames is the honest fallback. */
export const IOS_FALLBACK_CODES: readonly IosErrorCode[] = ["NO_MAC", "NO_XCODE", "NO_RUNTIME", "IOS_UNSUPPORTED", "NOT_GRANTED"]

const TEXT_CAP = 8000
function untrusted(text: string): string {
  const body = text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}\n…(cut)` : text
  return `<untrusted-app-content>\n${body.replace(/</g, "&lt;")}\n</untrusted-app-content>`
}

const KEYS: Record<MobileKey, IosKey | null> = { home: "home", back: null, recents: null, enter: "enter", delete: "delete", tab: "tab", menu: null, volume_up: "volume_up", volume_down: "volume_down", power: "lock" }
const KEY_NOTES: Partial<Record<MobileKey, string>> = { back: "iOS has no Back key: swipe right from the left edge (mobile_swipe fromX 5) or tap the app's own back button.", recents: "iOS has no Recents key.", menu: "iOS has no Menu key." }

export interface IosToolDeps {
  transport: () => IosTransport | null
  saveShot(chatId: string, bytes: Buffer, extension: "png" | "jpeg"): Promise<string>
  /** Scratch folder for the zipped build; defaults to the OS temp dir. */
  tmpDir?: string
}

interface DeviceState { udid: string; name: string; runtime: string; bootedByUs: boolean; size?: { width: number; height: number }; /** Bundles this project installed; the only ones `mobile_logcat` may read. */ bundles: Set<string> }

export function iosFail(code: IosErrorCode | string, message?: string): IosToolResult {
  const hint = (IOS_ERROR_HINTS as Record<string, string>)[code] ?? IOS_ERROR_HINTS.IOS_FAILED
  const detail = message && !hint.includes(message) ? ` ${redactSecrets(message).slice(0, 200)}` : ""
  return { ok: false, code, error: `${hint}${detail}`, ...(IOS_FALLBACK_CODES.includes(code as IosErrorCode) ? { fallback: "web", fallbackNote: "No iOS Simulator is reachable. The Preview panel can show the web target in an iPhone frame (preview_* tools); that is a browser, not iOS." } : {}) }
}

/**
 * The simulator the tools should use. A name or UDID the agent gave (still not one another project holds); otherwise an iPhone nobody
 * is using, never a simulator the owner has booted: that one is taken only when it is named. Pure.
 */
export function pickDevice(devices: IosDeviceInfo[], wanted?: string, claimed: ReadonlySet<string> = new Set()): IosDeviceInfo | null {
  const usable = devices.filter((d) => d.available && !claimed.has(d.udid))
  if (wanted) {
    const needle = wanted.trim().toLowerCase()
    return usable.find((d) => d.udid.toLowerCase() === needle) ?? usable.find((d) => d.name.toLowerCase() === needle) ?? usable.find((d) => d.name.toLowerCase().includes(needle)) ?? null
  }
  return usable.find((d) => d.state === "Shutdown" && d.isIphone) ?? usable.find((d) => d.state === "Shutdown") ?? null
}

export function createIosToolExecutor(deps: IosToolDeps) {
  const states = new Map<string, DeviceState>()
  /** UDIDs of the other projects: one project cannot start on, or drive, a simulator another project holds. */
  const claimedByOthers = (key: string) => new Set([...states].filter(([k]) => k !== key).map(([, s]) => s.udid))

  return async function executeIosTool(name: string, input: Record<string, any>, context: IosToolContext, target: { key: string; root: string }): Promise<IosToolResult> {
    const transport = deps.transport()
    if (!transport) return iosFail("NO_MAC")
    const call = (args: IosExecArgs) => transport.exec(context, args)
    const failed = (outcome: Extract<IosExecOutcome, { ok: false }>) => iosFail(outcome.code, outcome.message)

    const device = async (): Promise<{ state: DeviceState } | { fail: IosToolResult }> => {
      const known = states.get(target.key)
      // No silent adoption of whatever happens to be booted (the owner's own simulator, another project's): start explicitly first.
      if (known) return { state: known }
      return { fail: iosFail("NOT_BOOTED", "This project has no simulator yet: call mobile_preview_start first.") }
    }
    const withDevice = async (run: (state: DeviceState) => Promise<IosToolResult>): Promise<IosToolResult> => {
      const found = await device()
      return "fail" in found ? found.fail : run(found.state)
    }
    const screenSize = async (state: DeviceState): Promise<{ width: number; height: number } | IosToolResult> => {
      if (state.size) return state.size
      const shot = await call({ action: "screenshot", udid: state.udid })
      if (!shot.ok) return failed(shot)
      state.size = { width: Number(shot.data.width), height: Number(shot.data.height) }
      return state.size
    }

    try {
      switch (name) {
        case "mobile_preview_start": {
          const status = await call({ action: "status" })
          if (!status.ok) return failed(status)
          const problem = status.data.problem as IosErrorCode | undefined
          if (problem) return iosFail(problem)
          const listed = await call({ action: "list" })
          if (!listed.ok) return failed(listed)
          const devices = (listed.data.devices as IosDeviceInfo[]) ?? []
          const taken = claimedByOthers(target.key)
          const picked = pickDevice(devices, input.device, taken)
          if (!picked) {
            const heldElsewhere = input.device ? devices.some((d) => taken.has(d.udid) && pickDevice([d], input.device)) : false
            return iosFail("NO_DEVICE", heldElsewhere ? "That simulator is in use by another project." : input.device ? `Nothing matches "${String(input.device).slice(0, 60)}".` : "No free iPhone simulator on the Mac (the ones that are running belong to the owner or to other projects; name one to use it).")
          }
          const wasBooted = picked.state === "Booted"
          const booted = await call({ action: "boot", udid: picked.udid })
          if (!booted.ok) return failed(booted)
          states.set(target.key, { udid: picked.udid, name: picked.name, runtime: picked.runtimeName, bootedByUs: !wasBooted, bundles: states.get(target.key)?.udid === picked.udid ? states.get(target.key)!.bundles : new Set() })
          const inputPath = String(status.data.inputPath ?? "none")
          return {
            ok: true, platform: "ios", phase: "ready", device: { udid: picked.udid, name: picked.name, runtime: picked.runtimeName }, inputPath,
            note: inputPath === "none" ? "The simulator is ready, but the Mac has neither idb nor Accessibility for Gora: you can look (mobile_screenshot) and open links, not tap or type." : inputPath === "idb" ? "The simulator is ready." : `The simulator is ready. Touch goes through the Simulator window (${inputPath}) and is approximate: check with mobile_screenshot after a tap.`,
          }
        }
        case "mobile_preview_stop": {
          const state = states.get(target.key)
          if (!state) return { ok: true, phase: "off" }
          states.delete(target.key)
          if (!state.bootedByUs) return { ok: true, phase: "ready", note: "That simulator was already running when you started; it is left running." }
          const done = await call({ action: "shutdown", udid: state.udid })
          return done.ok ? { ok: true, phase: "off" } : failed(done)
        }
        case "mobile_install_apk": {
          return withDevice(async (state) => {
            let build
            try { build = await findIosBuild(target.root, input.path) } catch (error) {
              if (error instanceof IosBuildError) return iosFail(error.code, error.message)
              throw error
            }
            const dir = await mkdtemp(join(deps.tmpDir ?? tmpdir(), "gora-ios-"))
            try {
              let zipPath = build.path
              if (build.kind === "app") { zipPath = join(dir, "app.zip"); await packIosApp(build.path, zipPath) }
              const size = (await stat(zipPath)).size
              const remote = `gora-${randomBytes(8).toString("hex")}.zip`
              const file = await open(zipPath, "r")
              try {
                const buffer = Buffer.alloc(IOS_UPLOAD_PIECE_BYTES)
                for (let offset = 0; offset < size || offset === 0; offset += IOS_UPLOAD_PIECE_BYTES) {
                  if (context.signal?.aborted) return iosFail("IOS_FAILED", "Cancelled.")
                  const { bytesRead } = await file.read(buffer, 0, IOS_UPLOAD_PIECE_BYTES, offset)
                  const sent = await call({ action: "upload", name: remote, offset, content: buffer.subarray(0, bytesRead).toString("base64url"), done: offset + bytesRead >= size })
                  if (!sent.ok) return failed(sent)
                  if (offset + bytesRead >= size) break
                }
              } finally { await file.close() }
              const installed = await call({ action: "install", udid: state.udid, name: remote, ...(input.launch === false ? { launch: false } : {}) })
              if (installed.ok && typeof installed.data.bundleId === "string") state.bundles.add(installed.data.bundleId)
              return installed.ok ? { ok: true, platform: "ios", build: build.rel, bundleId: installed.data.bundleId, name: installed.data.name, launched: installed.data.launched } : failed(installed)
            } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined) }
          })
        }
        case "mobile_screenshot":
          return withDevice(async (state) => {
            const shot = await call({ action: "screenshot", udid: state.udid })
            if (!shot.ok) return failed(shot)
            state.size = { width: Number(shot.data.width), height: Number(shot.data.height) }
            const path = await deps.saveShot(context.parent.chatId, Buffer.from(String(shot.data.png), "base64"), "png")
            return { ok: true, platform: "ios", path, ...state.size }
          })
        case "mobile_snapshot":
          return { ok: false, code: "UNSUPPORTED_ACTION", error: "mobile_snapshot has no element tree on iOS: look with mobile_screenshot and tap by coordinates (screenshot pixels).", platform: "ios" }
        case "mobile_tap":
          if (input.ref) return { ok: false, code: "BAD_INPUT", error: "iOS has no element refs: give x and y in screenshot pixels (see mobile_screenshot width and height).", platform: "ios" }
          if (typeof input.x !== "number" || typeof input.y !== "number") return { ok: false, code: "BAD_INPUT", error: "Give x and y." }
          return withDevice(async (state) => {
            const done = await call({ action: "tap", udid: state.udid, x: input.x, y: input.y })
            return done.ok ? { ok: true, platform: "ios", inputPath: done.data.inputPath, ...(done.data.approximate ? { approximate: true } : {}) } : failed(done)
          })
        case "mobile_swipe":
          return withDevice(async (state) => {
            let from = { x: input.fromX, y: input.fromY }, to = { x: input.toX, y: input.toY }
            if (input.direction) {
              const size = await screenSize(state)
              if ("ok" in size) return size
              const { width, height } = size
              const cx = Math.round(width / 2), cy = Math.round(height / 2), dx = Math.round(width * 0.3), dy = Math.round(height * 0.3)
              const moves = { up: [[cx, cy + dy], [cx, cy - dy]], down: [[cx, cy - dy], [cx, cy + dy]], left: [[cx + dx, cy], [cx - dx, cy]], right: [[cx - dx, cy], [cx + dx, cy]] } as const
              const [a, b] = moves[input.direction as keyof typeof moves]
              from = { x: a[0], y: a[1] }; to = { x: b[0], y: b[1] }
            }
            if ([from.x, from.y, to.x, to.y].some((n) => typeof n !== "number")) return { ok: false, code: "BAD_INPUT", error: "Give a direction, or fromX, fromY, toX and toY." }
            const done = await call({ action: "swipe", udid: state.udid, fromX: from.x, fromY: from.y, toX: to.x, toY: to.y, ...(input.durationMs ? { durationMs: input.durationMs } : {}) })
            return done.ok ? { ok: true, platform: "ios", inputPath: done.data.inputPath } : failed(done)
          })
        case "mobile_text":
          return withDevice(async (state) => {
            const done = await call({ action: "text", udid: state.udid, text: input.text })
            return done.ok ? { ok: true, platform: "ios", inputPath: done.data.inputPath } : failed(done)
          })
        case "mobile_key": {
          const mapped = KEYS[input.key as MobileKey]
          if (!mapped) return { ok: false, code: "UNSUPPORTED_ACTION", error: KEY_NOTES[input.key as MobileKey] ?? "That key does not exist on iOS.", platform: "ios" }
          return withDevice(async (state) => {
            const done = await call({ action: "key", udid: state.udid, key: mapped })
            return done.ok ? { ok: true, platform: "ios", inputPath: done.data.inputPath } : failed(done)
          })
        }
        case "mobile_open_url":
          return withDevice(async (state) => {
            const done = await call({ action: "openUrl", udid: state.udid, url: input.url })
            return done.ok ? { ok: true, platform: "ios" } : failed(done)
          })
        case "mobile_logcat":
          return withDevice(async (state) => {
            // Only an app this project installed: the device also holds the owner's apps and other projects' builds.
            const bundleId: string | undefined = input.packageId ?? [...state.bundles].at(-1)
            if (!bundleId) return { ok: false, code: "BAD_INPUT", error: "Install the app first (mobile_install_apk): logs are read only for apps this project installed.", platform: "ios" }
            if (!state.bundles.has(bundleId)) return { ok: false, code: "BAD_INPUT", error: `Logs are read only for apps this project installed (${[...state.bundles].join(", ") || "none"}).`, platform: "ios" }
            const done = await call({ action: "logs", udid: state.udid, lines: input.lines ?? 100, ...(input.filter ? { filter: input.filter } : {}), bundleId })
            if (!done.ok) return failed(done)
            const lines = (done.data.lines as string[]) ?? []
            return { ok: true, platform: "ios", count: lines.length, lines: untrusted(redactSecrets(lines.join("\n"))) }
          })
      }
      return { ok: false, code: "BAD_INPUT", error: "Unknown tool." }
    } catch (error) {
      return iosFail("IOS_FAILED", error instanceof Error ? error.message : String(error))
    }
  }
}
