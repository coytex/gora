/**
 * «Телефон»: adb inside the device container, through `docker exec` with an argument list (no host shell, no network port).
 * Everything the agent or the panel sends is checked or quoted here, because `adb shell` joins its arguments into one
 * string for the phone's shell.
 */
import { MOBILE_KEYS, MOBILE_LOGCAT_MAX_LINES, type MobileKey } from "../../../shared/mobile-preview"
import type { DockerExec } from "../local-models/docker"

export const ADB_BIN = "/opt/android-sdk/platform-tools/adb"
export const SERIAL = "emulator-5554"

export class AdbError extends Error {
  constructor(message: string, readonly code: "BAD_INPUT" | "ADB_FAILED" = "ADB_FAILED") {
    super(message)
  }
}

/** One word for the phone's shell: single-quoted, any quote inside closed and reopened. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

const PACKAGE_ID = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/
export const isPackageId = (value: string): boolean => value.length <= 200 && PACKAGE_ID.test(value)

/** `input text` takes printable ASCII only; a space is `%s`. Returns the argument for the phone's shell. */
export function textArgument(text: string): string {
  if (!text.length || text.length > 1000) throw new AdbError("Text must be 1-1000 characters", "BAD_INPUT")
  // eslint-disable-next-line no-control-regex
  if (/[^\x20-\x7e]/.test(text)) throw new AdbError("Only plain ASCII text can be typed into the emulator (no Cyrillic or emoji yet)", "BAD_INPUT")
  return shellQuote(text.replace(/%/g, "%25").replace(/ /g, "%s"))
}

/** A link for `am start -d`: a scheme, no spaces or control characters, bounded. */
export function checkDeepLink(url: string): string {
  const trimmed = url.trim()
  // eslint-disable-next-line no-control-regex
  if (trimmed.length < 3 || trimmed.length > 2000 || /[\s\x00-\x1f]/.test(trimmed) || !/^[A-Za-z][A-Za-z0-9+.-]{1,30}:/.test(trimmed)) {
    throw new AdbError("Not a valid link (use a scheme like https:// or myapp://)", "BAD_INPUT")
  }
  return trimmed
}

export interface UiElement {
  ref: string
  role: string
  name: string
  x: number
  y: number
  w: number
  h: number
  flags: string[]
}

const attr = (node: string, name: string): string => {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(node)
  return match ? match[1]!.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&#10;/g, " ") : ""
}

/** The uiautomator dump as a short list: elements that have text, a description, an id or can be tapped. */
export function parseUiDump(xml: string, limit = 300): UiElement[] {
  const out: UiElement[] = []
  for (const match of xml.matchAll(/<node\b[^>]*>/g)) {
    const node = match[0]
    const bounds = /\sbounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/.exec(node)
    if (!bounds) continue
    const [x1, y1, x2, y2] = [Number(bounds[1]), Number(bounds[2]), Number(bounds[3]), Number(bounds[4])]
    if (x2 <= x1 || y2 <= y1) continue
    const text = attr(node, "text")
    const desc = attr(node, "content-desc")
    const id = attr(node, "resource-id").replace(/^.*:id\//, "")
    const clickable = attr(node, "clickable") === "true"
    const editable = /EditText/.test(attr(node, "class"))
    if (!text && !desc && !clickable && !editable) continue
    const role = (attr(node, "class").split(".").pop() || "view").replace(/View$/, "").toLowerCase() || "view"
    const flags = [clickable ? "tap" : "", editable ? "input" : "", attr(node, "checked") === "true" ? "checked" : "", attr(node, "enabled") === "false" ? "disabled" : ""].filter(Boolean)
    out.push({ ref: `ref_${out.length + 1}`, role, name: (text || desc || id).slice(0, 120), x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), w: x2 - x1, h: y2 - y1, flags })
    if (out.length >= limit) break
  }
  return out
}

export const describeElement = (el: UiElement): string => `${el.ref} ${el.role} "${el.name}" @${el.x},${el.y}${el.flags.length ? ` [${el.flags.join(",")}]` : ""}`

/** The newest `limit` logcat lines that contain `filter` (case-insensitive), bounded. */
export function filterLogcat(raw: string, limit: number, filter?: string): string[] {
  const max = Math.max(1, Math.min(MOBILE_LOGCAT_MAX_LINES, limit))
  const needle = filter?.toLowerCase()
  const lines = raw.split("\n").filter((line) => line.trim() && !line.startsWith("--------- beginning"))
  const kept = needle ? lines.filter((line) => line.toLowerCase().includes(needle)) : lines
  return kept.slice(-max).map((line) => line.slice(0, 500))
}

export interface Adb {
  bootCompleted(): Promise<boolean>
  key(name: MobileKey): Promise<void>
  tap(x: number, y: number): Promise<void>
  swipe(x1: number, y1: number, x2: number, y2: number, ms: number): Promise<void>
  text(text: string): Promise<void>
  openUrl(url: string): Promise<void>
  /** Installs the APK at a path INSIDE the container; returns the package id it put there (new, or the most recently updated one on a reinstall). */
  install(containerPath: string): Promise<string | null>
  launch(packageId: string): Promise<void>
  /** Asks for landscape or portrait and returns what the screen is actually in (an app may refuse to rotate). */
  rotate(landscape: boolean): Promise<boolean>
  /** PNG written to a path inside the container (the state folder is shared with the host). */
  screenshot(containerPath: string): Promise<void>
  uiDump(): Promise<string>
  screenSize(): Promise<{ width: number; height: number } | null>
  logcat(lines: number, options?: { packageId?: string; filter?: string }): Promise<string[]>
}

export function createAdb(exec: DockerExec, container: string, options: { sleep?: (ms: number) => Promise<void> } = {}): Adb {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const base = (args: string[], timeoutMs = 20_000) => exec(["exec", container, ADB_BIN, "-s", SERIAL, ...args], { timeoutMs })
  const shell = async (args: string[], timeoutMs?: number) => {
    try {
      return (await base(["shell", ...args], timeoutMs)).stdout
    } catch (error) {
      throw new AdbError(error instanceof Error ? error.message.slice(0, 300) : "adb failed")
    }
  }
  /** true when the display is turned a quarter (1) or three quarters (3), from the display viewport. */
  const orientation = async (): Promise<boolean> => {
    const match = /DisplayViewport\{[^}]*?orientation=(\d)/.exec(await shell(["dumpsys", "display"]).catch(() => ""))
    return match ? match[1] === "1" || match[1] === "3" : false
  }
  const thirdParty = async (): Promise<Set<string>> => new Set((await shell(["pm", "list", "packages", "-3"])).split("\n").map((line) => line.replace(/^package:/, "").trim()).filter(Boolean))
  return {
    async bootCompleted() {
      try {
        return (await base(["shell", "getprop", "sys.boot_completed"], 8000)).stdout.trim() === "1"
      } catch {
        return false
      }
    },
    async key(name) {
      const code = MOBILE_KEYS[name]
      if (!code) throw new AdbError("Unknown key", "BAD_INPUT")
      await shell(["input", "keyevent", code])
    },
    async tap(x, y) {
      await shell(["input", "tap", String(Math.round(x)), String(Math.round(y))])
    },
    async swipe(x1, y1, x2, y2, ms) {
      await shell(["input", "swipe", ...[x1, y1, x2, y2].map((n) => String(Math.round(n))), String(Math.max(50, Math.min(3000, Math.round(ms))))])
    },
    async text(text) {
      await shell(["input", "text", textArgument(text)])
    },
    async openUrl(url) {
      await shell(["am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", shellQuote(checkDeepLink(url))])
    },
    async install(containerPath) {
      const before = await thirdParty()
      try {
        const { stdout } = await base(["install", "-r", "-t", containerPath], 120_000)
        if (!/Success/.test(stdout)) throw new AdbError(stdout.trim().slice(0, 300) || "Install failed")
      } catch (error) {
        if (error instanceof AdbError) throw error
        throw new AdbError(error instanceof Error ? error.message.slice(0, 300) : "Install failed")
      }
      const after = [...(await thirdParty())].filter(isPackageId)
      const added = after.filter((id) => !before.has(id))
      if (added.length) return added[0]!
      // A reinstall adds nothing: the package updated last is the one.
      let best: { id: string; at: string } | null = null
      for (const id of after.slice(0, 20)) {
        const at = /lastUpdateTime=(\S+ \S+)/.exec(await shell(["dumpsys", "package", id]).catch(() => ""))?.[1] ?? ""
        if (at && (!best || at > best.at)) best = { id, at }
      }
      return best?.id ?? null
    },
    async launch(packageId) {
      if (!isPackageId(packageId)) throw new AdbError("Not a package id", "BAD_INPUT")
      await shell(["monkey", "-p", packageId, "-c", "android.intent.category.LAUNCHER", "1"])
    },
    async rotate(landscape) {
      // Turn the phone, not just the app: the emulator's accelerometer drives the guest AND the emulator window, so the
      // streamed picture changes shape with it (a settings-only rotation leaves a sideways picture in a portrait window).
      await shell(["settings", "put", "system", "accelerometer_rotation", "1"])
      try {
        await exec(["exec", "-e", "HOME=/state/home", container, ADB_BIN, "-s", SERIAL, "emu", "sensor", "set", "acceleration", landscape ? "9.81:0:0" : "0:9.81:0"], { timeoutMs: 15_000 })
      } catch (error) {
        throw new AdbError(error instanceof Error ? error.message.slice(0, 300) : "rotate failed")
      }
      for (let attempt = 0; attempt < 10; attempt++) {
        const now = await orientation()
        if (now === landscape) return now
        await sleep(500)
      }
      return orientation()
    },
    async screenshot(containerPath) {
      // A fixed command: the only variable is a path we build ourselves (checked here).
      if (!/^\/state\/[A-Za-z0-9_.-]+\.png$/.test(containerPath)) throw new AdbError("Bad screenshot path", "BAD_INPUT")
      try {
        await exec(["exec", container, "sh", "-c", `${ADB_BIN} -s ${SERIAL} exec-out screencap -p > ${containerPath}`], { timeoutMs: 20_000 })
      } catch (error) {
        throw new AdbError(error instanceof Error ? error.message.slice(0, 300) : "screenshot failed")
      }
    },
    async uiDump() {
      // `dump /dev/tty` prints nothing on this image: dump to a file on the phone and read it back.
      await shell(["uiautomator", "dump", "/sdcard/gora-ui.xml"], 25_000)
      const out = await shell(["cat", "/sdcard/gora-ui.xml"], 15_000)
      const start = out.indexOf("<?xml")
      return start >= 0 ? out.slice(start) : out
    },
    async screenSize() {
      const match = /Physical size:\s*(\d+)x(\d+)/.exec(await shell(["wm", "size"]))
      return match ? { width: Number(match[1]), height: Number(match[2]) } : null
    },
    async logcat(lines, options = {}) {
      let args = ["logcat", "-d", "-t", "2000", "-v", "threadtime"]
      if (options.packageId) {
        if (!isPackageId(options.packageId)) throw new AdbError("Not a package id", "BAD_INPUT")
        const pid = (await shell(["pidof", "-s", options.packageId]).catch(() => "")).trim()
        if (pid && /^\d+$/.test(pid)) args = [...args, `--pid=${pid}`]
        else return []
      }
      return filterLogcat((await base(args, 20_000)).stdout, lines, options.filter)
    },
  }
}
