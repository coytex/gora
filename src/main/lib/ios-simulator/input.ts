/**
 * How taps, swipes, text and keys reach the iOS Simulator. Three ways, best first, and the service reports which one it uses:
 *  1. `idb` (Facebook idb): exact touch and keys by device points, no window needed.
 *  2. `cgevent`: mouse and keyboard events posted to the Simulator window (JXA/Quartz, needs Accessibility for Gora). The device point is mapped
 *     into the window, which is approximate (title bar and bezel are assumed), so the result is flagged `approximate`.
 *  3. `applescript`: System Events keystrokes only. No touch, so only text, hardware keys and rotation work. These go to whatever app is in
 *     front, so every script checks `frontmost of process "Simulator"` right before each keystroke and stops when it is not.
 */
import { readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { IosInputPath, IosKey } from "../../../shared/executor-protocol"
import { IosError, type Run } from "./errors"

export interface WindowRect { x: number; y: number; width: number; height: number; /** How many Simulator windows are on screen (the cgevent path needs exactly one). */ count?: number }

/** The window-level operations of the cgevent path, injectable so tests need no Mac. */
export interface NativeInput {
  trusted(): Promise<boolean>
  simulatorWindow(): Promise<WindowRect | null>
  /** Brings the Simulator forward on this device (it opens the app when it is not running). */
  activate(udid: string): Promise<void>
  /** Left button down at the first point, drag through the rest, up at the last; one point is a click. */
  mouse(points: { x: number; y: number }[], stepMs: number): Promise<void>
  typeText(text: string): Promise<void>
  key(code: number, flags: number): Promise<void>
}

export const SIMULATOR_TITLE_BAR = 28
const CMD = 1 << 20, SHIFT = 1 << 17

/** A device point (iOS points, origin top left of the screen) to a point on the display, given the Simulator window. Pure. */
export function mapDevicePoint(window: WindowRect, screen: { width: number; height: number }, point: { x: number; y: number }): { x: number; y: number } {
  const contentH = Math.max(1, window.height - SIMULATOR_TITLE_BAR)
  const scale = Math.min(window.width / screen.width, contentH / screen.height)
  const offsetX = window.x + (window.width - screen.width * scale) / 2
  const offsetY = window.y + SIMULATOR_TITLE_BAR + (contentH - screen.height * scale) / 2
  return { x: Math.round(offsetX + point.x * scale), y: Math.round(offsetY + point.y * scale) }
}

const HID: Partial<Record<IosKey, number>> = { enter: 40, escape: 41, delete: 42, tab: 43 }
const MAC_KEY: Partial<Record<IosKey, [number, number]>> = { enter: [36, 0], delete: [51, 0], tab: [48, 0], escape: [53, 0], home: [4, CMD | SHIFT], lock: [37, CMD] }
const IDB_BUTTON: Partial<Record<IosKey, string>> = { home: "HOME", lock: "LOCK", siri: "SIRI" }

export interface InputDriver {
  path: IosInputPath
  approximate: boolean
  tap(udid: string, point: { x: number; y: number }, screen: { width: number; height: number }): Promise<void>
  swipe(udid: string, from: { x: number; y: number }, to: { x: number; y: number }, durationMs: number, screen: { width: number; height: number }): Promise<void>
  text(udid: string, text: string): Promise<void>
  key(udid: string, key: IosKey): Promise<void>
  rotate(udid: string, direction: "left" | "right"): Promise<void>
}

/** Within this ratio the window's content must match the screen's aspect, or the point mapping is a guess and the tap is refused. */
export const ASPECT_TOLERANCE = 0.04
export const FRONTMOST_CHECK = 'if (frontmost of process "Simulator") is not true then error "Simulator is not frontmost" number 1001'

const unsupported = (what: string, path: IosInputPath) => new IosError("UNSUPPORTED_ACTION", `${what} needs idb or Accessibility for Gora; the available input path is "${path}".`)

export interface DetectedInput { path: IosInputPath; idb?: string }

/** Finds the best path: idb on PATH (or in a Homebrew/pip location), then Accessibility for the cgevent path, then bare AppleScript. */
/** `pip3 install --user fb-idb` puts the client in ~/Library/Python/<version>/bin, which no GUI app has on its PATH. */
function pipUserIdb(): string[] {
  try {
    const base = join(homedir(), "Library", "Python")
    return readdirSync(base).filter((v) => /^\d+\.\d+$/.test(v)).sort().reverse().map((v) => join(base, v, "bin", "idb"))
  } catch { return [] }
}
/** The idb client that answers `--help`, or null. */
export async function findIdb(run: Run): Promise<string | null> {
  for (const candidate of ["idb", "/opt/homebrew/bin/idb", "/usr/local/bin/idb", ...pipUserIdb()]) {
    try {
      const result = await run(candidate, ["--help"], { timeoutMs: 8000 })
      if (result.code === 0) return candidate
    } catch { /* not installed here */ }
  }
  return null
}
export async function detectInput(run: Run, native: NativeInput | null): Promise<DetectedInput> {
  const idb = await findIdb(run)
  if (idb) return { path: "idb", idb }
  try { if (native && (await native.trusted())) return { path: "cgevent" } } catch { /* fall through */ }
  try {
    const result = await run("/usr/bin/osascript", ["-e", "return 1"], { timeoutMs: 5000 })
    if (result.code === 0) return { path: "applescript" }
  } catch { /* no osascript */ }
  return { path: "none" }
}

export function createInputDriver(detected: DetectedInput, deps: { run: Run; native: NativeInput | null; sleep(ms: number): Promise<void> }): InputDriver {
  const { run, native } = deps
  const idb = detected.idb ?? "idb"
  const idbRun = async (udid: string, args: string[]) => {
    const result = await run(idb, ["ui", ...args.slice(0, 1), "--udid", udid, ...args.slice(1)], { timeoutMs: 20_000 })
    if (result.code !== 0) throw new IosError("SIMCTL_FAILED", `idb: ${result.stderr.split("\n").find(Boolean)?.slice(0, 160) ?? "failed"}`)
  }
  const script = async (lines: string[], args: string[] = []) => {
    const result = await run("/usr/bin/osascript", [...lines.flatMap((line) => ["-e", line]), ...(args.length ? ["--", ...args] : [])], { timeoutMs: 10_000 })
    if (result.code !== 0) {
      if (/not frontmost|1001/.test(result.stderr.toString())) throw new IosError("IOS_FAILED", "The Simulator was not the front app, so nothing was typed (keys never go to another app). Try again.")
      throw new IosError("NO_INPUT_PATH", "System Events refused the keystroke: allow Accessibility for Gora in System Settings > Privacy & Security.")
    }
  }
  /** System Events script with the frontmost check before the body; `each` repeats check and body for every argument (text pieces). */
  const keystrokeLines = (body: string, each = false) => [
    "on run argv", 'tell application "Simulator" to activate', "delay 0.2", 'tell application "System Events"',
    ...(each ? ["repeat with part in argv", FRONTMOST_CHECK, body, "end repeat"] : [FRONTMOST_CHECK, body]),
    "end tell", "end run",
  ]
  const cgKey = async (udid: string, code: number, flags: number) => {
    await native!.activate(udid)
    await native!.key(code, flags)
  }
  const window = async (udid: string, screen: { width: number; height: number }) => {
    await native!.activate(udid)
    await deps.sleep(300)
    const rect = await native!.simulatorWindow()
    if (!rect) throw new IosError("NO_INPUT_PATH", "The Simulator window is not visible on this Mac's display.")
    // Which window belongs to which device cannot be read back, so with two open a tap could land on the owner's own simulator.
    if ((rect.count ?? 1) > 1) throw new IosError("UNSUPPORTED_ACTION", "More than one Simulator window is open, so a tap could land on the wrong device. Close the other Simulator windows, or install idb.")
    const content = Math.max(1, rect.height - SIMULATOR_TITLE_BAR)
    if (Math.abs(rect.width / content / (screen.width / screen.height) - 1) > ASPECT_TOLERANCE) throw new IosError("UNSUPPORTED_ACTION", "The Simulator window does not match the device screen (bezel or odd size), so the tap position would be a guess. Use idb or Simulator > Window > Show Device Bezels off.")
    return rect
  }

  if (detected.path === "idb") {
    return {
      path: "idb", approximate: false,
      tap: (udid, p) => idbRun(udid, ["tap", String(Math.round(p.x)), String(Math.round(p.y))]),
      swipe: (udid, a, b, ms) => idbRun(udid, ["swipe", String(Math.round(a.x)), String(Math.round(a.y)), String(Math.round(b.x)), String(Math.round(b.y)), "--duration", String(ms / 1000)]),
      text: (udid, text) => idbRun(udid, ["text", "--", text]),
      key: async (udid, key) => {
        const button = IDB_BUTTON[key], hid = HID[key]
        if (button) return idbRun(udid, ["button", button])
        if (hid !== undefined) return idbRun(udid, ["key", String(hid)])
        throw unsupported(`The ${key} key`, "idb")
      },
      rotate: async (udid, direction) => {
        if (native && (await native.trusted().catch(() => false))) return cgKey(udid, direction === "left" ? 123 : 124, CMD)
        await script(keystrokeLines(`key code ${direction === "left" ? 123 : 124} using command down`))
      },
    }
  }
  if (detected.path === "cgevent" && native) {
    return {
      path: "cgevent", approximate: true,
      tap: async (udid, p, screen) => { const rect = await window(udid, screen); await native.mouse([mapDevicePoint(rect, screen, p)], 40) },
      swipe: async (udid, a, b, ms, screen) => {
        const rect = await window(udid, screen)
        const steps = Math.max(4, Math.min(30, Math.round(ms / 20)))
        const points = Array.from({ length: steps + 1 }, (_, i) => mapDevicePoint(rect, screen, { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }))
        await native.mouse(points, Math.max(5, Math.round(ms / steps)))
      },
      text: async (udid, text) => { await native.activate(udid); await native.typeText(text) },
      key: async (udid, key) => {
        const code = MAC_KEY[key]
        if (!code) throw unsupported(`The ${key} key`, "cgevent")
        await cgKey(udid, code[0], code[1])
      },
      rotate: (udid, direction) => cgKey(udid, direction === "left" ? 123 : 124, CMD),
    }
  }
  if (detected.path === "applescript") {
    const codes = (key: IosKey) => {
      const code = MAC_KEY[key]
      if (!code) throw unsupported(`The ${key} key`, "applescript")
      const using = code[1] ? ` using {${[code[1] & CMD ? "command down" : "", code[1] & SHIFT ? "shift down" : ""].filter(Boolean).join(", ")}}` : ""
      return `key code ${code[0]}${using}`
    }
    return {
      path: "applescript", approximate: true,
      tap: async () => { throw unsupported("Touch", "applescript") },
      swipe: async () => { throw unsupported("Touch", "applescript") },
      text: (_udid, text) => script(keystrokeLines("keystroke (part as text)", true), text.match(/[\s\S]{1,20}/g) ?? []),
      key: (_udid, key) => script(keystrokeLines(codes(key))),
      rotate: (_udid, direction) => script(keystrokeLines(`key code ${direction === "left" ? 123 : 124} using command down`)),
    }
  }
  const none = async () => { throw new IosError("NO_INPUT_PATH") }
  return { path: "none", approximate: false, tap: none, swipe: none, text: none, key: none, rotate: none }
}

/** The real cgevent helper: JXA/Quartz through osascript, like the executor's other native UI code. Every post re-checks that the Simulator is the frontmost app. */
export function createJxaNativeInput(run: Run): NativeInput {
  const jxa = async (body: string): Promise<string> => {
    const result = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", `ObjC.import('Cocoa'); ObjC.import('Quartz'); ObjC.import('ApplicationServices'); ${body}`], { timeoutMs: 20_000 })
    if (result.code !== 0) throw new IosError("NO_INPUT_PATH", "The Simulator input script failed: allow Accessibility for Gora in System Settings > Privacy & Security.")
    return result.stdout.toString("utf8").trim()
  }
  const front = "function front(){const a=$.NSWorkspace.sharedWorkspace.frontmostApplication;return ObjC.unwrap(a.bundleIdentifier)==='com.apple.iphonesimulator';} function guard(){if(!front())throw new Error('Simulator is not frontmost');}"
  return {
    trusted: async () => (await jxa("String($.AXIsProcessTrusted())")) === "true",
    simulatorWindow: async () => {
      const text = await jxa("const rows=ObjC.deepUnwrap($.CGWindowListCopyWindowInfo(17,0)).filter(w=>w.kCGWindowOwnerName==='Simulator'&&w.kCGWindowLayer===0&&w.kCGWindowBounds.Width>100).sort((a,b)=>b.kCGWindowBounds.Width*b.kCGWindowBounds.Height-a.kCGWindowBounds.Width*a.kCGWindowBounds.Height);JSON.stringify(rows.length?{x:rows[0].kCGWindowBounds.X,y:rows[0].kCGWindowBounds.Y,width:rows[0].kCGWindowBounds.Width,height:rows[0].kCGWindowBounds.Height,count:rows.length}:null)")
      const value: unknown = JSON.parse(text)
      const r = value as WindowRect | null
      return r && [r.x, r.y, r.width, r.height].every(Number.isFinite) ? { ...r, ...(Number.isFinite(r.count) ? { count: r.count } : {}) } : null
    },
    activate: async (udid) => {
      const result = await run("/usr/bin/open", ["-a", "Simulator", "--args", "-CurrentDeviceUDID", udid], { timeoutMs: 15_000 })
      if (result.code !== 0) throw new IosError("NO_INPUT_PATH", "Could not open the Simulator window.")
      await jxa("delay(0.4);$.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.apple.iphonesimulator').objectAtIndex(0).activateWithOptions(2);delay(0.2);'ok'")
    },
    mouse: async (points, stepMs) => {
      const list = JSON.stringify(points.map((p) => [Math.round(p.x), Math.round(p.y)]))
      await jxa(`${front} const pts=${list};const step=${Math.max(1, Math.round(stepMs))}/1000;function post(t,p){guard();const e=$.CGEventCreateMouseEvent(null,t,$.CGPointMake(p[0],p[1]),0);$.CGEventPost(0,e);}post(5,pts[0]);delay(0.03);post(1,pts[0]);for(let i=1;i<pts.length;i++){delay(step);post(6,pts[i]);}delay(0.03);post(2,pts[pts.length-1]);'ok'`)
    },
    typeText: async (text) => {
      const chunks: string[] = []
      for (let i = 0; i < text.length; i += 20) chunks.push(text.slice(i, i + 20))
      await jxa(`${front} const chunks=${JSON.stringify(chunks)};for(const part of chunks){guard();const data=$(part).dataUsingEncoding(0x94000100),down=$.CGEventCreateKeyboardEvent(null,0,true),up=$.CGEventCreateKeyboardEvent(null,0,false);$.CGEventKeyboardSetUnicodeString(down,part.length,data.bytes);$.CGEventKeyboardSetUnicodeString(up,part.length,data.bytes);$.CGEventPost(0,down);$.CGEventPost(0,up);delay(0.02);}'ok'`)
    },
    key: async (code, flags) => {
      await jxa(`${front} guard();const down=$.CGEventCreateKeyboardEvent(null,${code | 0},true),up=$.CGEventCreateKeyboardEvent(null,${code | 0},false);$.CGEventSetFlags(down,${flags | 0});$.CGEventSetFlags(up,${flags | 0});$.CGEventPost(0,down);$.CGEventPost(0,up);'ok'`)
    },
  }
}
