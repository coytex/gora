import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Run, RunResult } from "../errors"

export const IPHONE = "A1B2C3D4-0000-4000-8000-000000000001"
export const IPHONE_SE = "A1B2C3D4-0000-4000-8000-000000000002"
export const IPAD = "A1B2C3D4-0000-4000-8000-000000000003"
export const OLD = "A1B2C3D4-0000-4000-8000-000000000004"
export const TV = "A1B2C3D4-0000-4000-8000-000000000005"

/** `xcrun simctl list -j` in the documented shape (trimmed): an iOS 18.2 runtime with three devices, an iOS 17.5 runtime that is not installed properly, and a tvOS runtime. */
export function simctlListJson(states: Partial<Record<string, string>> = {}): string {
  return JSON.stringify({
    devicetypes: [{ name: "iPhone 16 Pro", identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro" }],
    runtimes: [
      { bundlePath: "/Library/Developer/CoreSimulator/Volumes/iOS_22C150/iOS 18.2.simruntime", buildversion: "22C150", platform: "iOS", identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-2", version: "18.2", isInternal: false, isAvailable: true, name: "iOS 18.2" },
      { buildversion: "21F79", platform: "iOS", identifier: "com.apple.CoreSimulator.SimRuntime.iOS-17-5", version: "17.5", isAvailable: false, availabilityError: "runtime profile not found", name: "iOS 17.5" },
      { buildversion: "22J5", platform: "tvOS", identifier: "com.apple.CoreSimulator.SimRuntime.tvOS-18-2", version: "18.2", isAvailable: true, name: "tvOS 18.2" },
    ],
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [
        { dataPath: "/Users/me/Library/Developer/CoreSimulator/Devices/x/data", logPath: "/Users/me/Library/Logs/CoreSimulator/x", udid: IPAD, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M4", state: states[IPAD] ?? "Shutdown", name: "iPad Pro 11-inch (M4)" },
        { udid: IPHONE_SE, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation", state: states[IPHONE_SE] ?? "Shutdown", name: "iPhone SE (3rd generation)" },
        { udid: IPHONE, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro", state: states[IPHONE] ?? "Shutdown", name: "iPhone 16 Pro" },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-17-5": [
        { udid: OLD, isAvailable: false, availabilityError: "runtime profile not found", deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-15", state: "Shutdown", name: "iPhone 15" },
      ],
      "com.apple.CoreSimulator.SimRuntime.tvOS-18-2": [
        { udid: TV, isAvailable: true, deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.Apple-TV-4K-3rd-generation-4K", state: "Shutdown", name: "Apple TV 4K (3rd generation)" },
      ],
    },
    pairs: {},
  })
}

/** A PNG with a real header of the given pixel size (the body is not decodable and does not need to be). */
export function png(width: number, height: number, salt = 0): Buffer {
  const bytes = Buffer.alloc(40, salt)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write("IHDR", 12, "ascii")
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

const ok = (stdout = "", stderr = ""): RunResult => ({ code: 0, stdout: Buffer.from(stdout), stderr, timedOut: false })
const fail = (stderr: string, code = 1): RunResult => ({ code, stdout: Buffer.alloc(0), stderr, timedOut: false })

export interface FakeMacOptions {
  xcode?: boolean
  simctlFound?: boolean
  states?: Partial<Record<string, string>>
  idb?: boolean
  osascript?: boolean
  screen?: { width: number; height: number }
  /** Names inside the zip `unzip -Z1` reports. */
  zipEntries?: string[]
  /** Unix mode letter per entry name for `unzip -Z -l` ("l" = symlink); default "-" (and "d" for names ending in /). */
  zipModes?: Record<string, string>
  /** Uncompressed size every entry reports in `unzip -Z -l`. */
  zipEntryBytes?: number
  /** Replaces the `unzip -Z -l` output wholesale. */
  zipLong?: string
  plist?: Record<string, unknown>
  screenshotSalt?: () => number
  logText?: string
  installFails?: string
}

/** A Mac as seen through `run`: simctl, xcode-select, idb, osascript, unzip, ditto and plutil answer from fixtures. Every call is recorded. */
export function fakeMac(options: FakeMacOptions = {}) {
  const calls: { file: string; args: string[] }[] = []
  const states: Record<string, string> = { ...options.states } as Record<string, string>
  const screen = options.screen ?? { width: 1206, height: 2622 }
  const plist = options.plist ?? { CFBundleIdentifier: "com.example.demo", CFBundleDisplayName: "Demo", CFBundleSupportedPlatforms: ["iPhoneSimulator"] }
  let plistText = JSON.stringify(plist)
  const run: Run = async (file, args) => {
    calls.push({ file, args })
    if (file === "/usr/bin/xcode-select") return options.xcode === false ? fail("xcode-select: error: unable to get active developer directory", 2) : ok("/Applications/Xcode.app/Contents/Developer\n")
    if (file === "/usr/bin/xcrun" && args[0] === "--find") return options.simctlFound === false ? fail("xcrun: error: unable to find utility \"simctl\", not a developer tool or in PATH", 72) : ok("/Applications/Xcode.app/.../simctl")
    if (file === "/usr/bin/xcodebuild") return ok("Xcode 16.2\nBuild version 16C5032a\n")
    if (file === "idb" || file.endsWith("/idb")) {
      if (args[0] === "--help") { if (options.idb) return ok("usage: idb"); throw Object.assign(new Error("spawn idb ENOENT"), { code: "ENOENT" }) }
      return options.idb ? ok() : fail("no idb")
    }
    if (file === "/usr/bin/osascript") return options.osascript === false ? fail("no") : ok("1")
    if (file === "/usr/bin/unzip") {
      const entries = options.zipEntries ?? ["Demo.app/", "Demo.app/Info.plist", "Demo.app/Demo"]
      if (args[0] !== "-Z") return ok(entries.join("\n"))
      if (options.zipLong !== undefined) return ok(options.zipLong)
      const rows = entries.map((name) => `${options.zipModes?.[name] ?? (name.endsWith("/") ? "d" : "-")}rwxr-xr-x  2.0 unx ${String(name.endsWith("/") ? 0 : options.zipEntryBytes ?? 100).padStart(8)} bx       50 defN 24-Jan-01 10:00 ${name}`)
      return ok(["Archive:  x.zip", `Zip file size: 999 bytes, number of entries: ${entries.length}`, ...rows, `${entries.length} files, 100 bytes uncompressed, 50 bytes compressed:  50.0%`].join("\n"))
    }
    if (file === "/usr/bin/ditto") {
      const dir = args[args.length - 1]!
      await mkdir(join(dir, "Demo.app"), { recursive: true })
      await writeFile(join(dir, "Demo.app", "Info.plist"), "plist")
      return ok()
    }
    if (file === "/usr/bin/plutil") return ok(plistText)
    if (file === "/usr/bin/open") return ok()
    if (file === "/usr/bin/xcrun" && args[0] === "simctl") {
      const [, verb, udid] = args
      if (verb === "list") return ok(simctlListJson(states))
      if (verb === "boot") {
        if (states[udid!] === "Booted") return fail("An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot device in current state: Booted", 149)
        states[udid!] = "Booted"
        return ok()
      }
      if (verb === "bootstatus") return ok("Device already booted, nothing to do.")
      if (verb === "shutdown") {
        if (states[udid!] !== "Booted") return fail("Unable to shutdown device in current state: Shutdown", 163)
        states[udid!] = "Shutdown"
        return ok()
      }
      if (states[udid!] !== "Booted" && verb !== "spawn" ) {
        if (verb === "get_app_container") return fail("not booted")
        return fail("An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to lookup in current state: Shutdown", 164)
      }
      if (verb === "io") {
        const file = args[args.length - 1]!
        await writeFile(file, png(screen.width, screen.height, options.screenshotSalt?.() ?? 0))
        return ok()
      }
      if (verb === "install") return options.installFails ? fail(options.installFails) : ok()
      if (verb === "launch") return ok(`${args[3]}: 4321\n`)
      if (verb === "openurl") return ok()
      if (verb === "get_app_container") return ok("/Users/me/Library/Developer/CoreSimulator/Devices/x/data/Containers/Bundle/Application/ABC/Demo.app\n")
      if (verb === "spawn") return ok(options.logText ?? "Timestamp               Ty Process[PID:TID]\n2026-12-03 10:00:00.1 Df Demo[4321:1] hello world\n2026-12-03 10:00:01.2 E  Demo[4321:1] Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789\n")
    }
    return fail(`unexpected: ${file} ${args.join(" ")}`)
  }
  return { run, calls, states, setPlist: (value: Record<string, unknown>) => { plistText = JSON.stringify(value) } }
}
