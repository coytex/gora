import { describe, expect, it } from "vitest"
import { isOpenableUrl, logPredicate, parseLaunchPid, parseSimctlList, pngSize, pointScale, simctlMessage, tailLog } from "../simctl"
import { IPAD, IPHONE, IPHONE_SE, OLD, png, simctlListJson } from "./fixtures"

describe("parseSimctlList", () => {
  const parsed = parseSimctlList(simctlListJson({ [IPHONE_SE]: "Booted" }))

  it("keeps iOS runtimes only and flags the one that is not installed properly", () => {
    expect(parsed.runtimes.map((r) => [r.name, r.available])).toEqual([["iOS 18.2", true], ["iOS 17.5", false]])
  })
  it("keeps iOS devices, drops tvOS, and orders booted first, then iPhones, newest runtime first", () => {
    expect(parsed.devices.map((d) => d.name)).toEqual(["iPhone SE (3rd generation)", "iPhone 16 Pro", "iPhone 15", "iPad Pro 11-inch (M4)"])
    expect(parsed.devices.some((d) => d.name.includes("Apple TV"))).toBe(false)
  })
  it("marks availability from the device and from its runtime, and iPhones from the device type", () => {
    const byId = Object.fromEntries(parsed.devices.map((d) => [d.udid, d]))
    expect(byId[OLD]!.available).toBe(false)
    expect(byId[IPHONE]).toMatchObject({ available: true, isIphone: true, state: "Shutdown", runtimeName: "iOS 18.2" })
    expect(byId[IPAD]!.isIphone).toBe(false)
    expect(byId[IPHONE_SE]!.state).toBe("Booted")
  })
  it("throws on text that is not JSON, and ignores devices with a malformed udid", () => {
    expect(() => parseSimctlList("Xcode is not installed")).toThrow()
    const odd = JSON.stringify({ runtimes: [], devices: { "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [{ udid: "not-a-udid", name: "x" }] } })
    expect(parseSimctlList(odd).devices).toEqual([])
  })
})

describe("small helpers", () => {
  it("reads a PNG's size from its header and refuses anything else", () => {
    expect(pngSize(png(1170, 2532))).toEqual({ width: 1170, height: 2532 })
    expect(pngSize(Buffer.from("not a png at all, just text........"))).toBeNull()
  })
  it("guesses the point scale: iPads 2x, narrow phones 2x, wide phones 3x", () => {
    expect(pointScale({ isIphone: true }, 1206)).toBe(3)
    expect(pointScale({ isIphone: true }, 750)).toBe(2)
    expect(pointScale({ isIphone: false }, 2048)).toBe(2)
  })
  it("reads the pid of a launch", () => { expect(parseLaunchPid("com.example.demo: 4321\n")).toBe(4321); expect(parseLaunchPid("")).toBeNull() })
  it("opens web and app links only", () => {
    expect(isOpenableUrl("https://example.com/a")).toBe(true)
    expect(isOpenableUrl("myapp://screen/1")).toBe(true)
    for (const bad of ["file:///etc/passwd", "javascript://x", "data://x", "example.com", "https://a b", "about://blank"]) expect(isOpenableUrl(bad)).toBe(false)
  })
  it("builds the log predicate from fixed pieces only", () => {
    expect(logPredicate("com.example.demo", "Demo")).toBe('subsystem == "com.example.demo" OR processImagePath ENDSWITH "/Demo"')
    expect(logPredicate("com.example.demo", 'x" OR 1==1 OR "')).toBe('subsystem == "com.example.demo"')
    expect(logPredicate(undefined, "Demo")).toBeUndefined()
  })
  it("tails and filters log text, dropping the header", () => {
    const text = "Timestamp  Ty Process[PID:TID]\na one\nb two\nc three\n"
    expect(tailLog(text, 2)).toEqual(["b two", "c three"])
    expect(tailLog(text, 5, "TWO")).toEqual(["b two"])
  })
  it("keeps simctl's useful line and hides the home folder", () => {
    expect(simctlMessage("An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot /Users/me/x")).toBe("Unable to boot ~/x")
  })
})

import { REAL_NO_RUNTIME } from "./real-simctl-no-runtime"
describe("a real `simctl list -j` from a Mac with Xcode but no iOS runtime", () => {
  const parsed = parseSimctlList(JSON.stringify(REAL_NO_RUNTIME))
  it("has no runtime and no usable device, which the service reports as NO_RUNTIME", () => {
    expect(parsed.runtimes).toEqual([])
    expect(parsed.devices.length).toBeGreaterThan(0)
    expect(parsed.devices.every((d) => !d.available)).toBe(true)
    expect(parsed.devices[0]!.isIphone).toBe(true)
  })
})
