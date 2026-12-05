import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { detectMobileProject, looksLikeMobileProject, MOBILE_DETECT_TTL_MS, resetMobileDetectCacheForTests } from "../project-detect"

let dir = ""
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-mobile-detect-")); resetMobileDetectCacheForTests() })
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const put = (path: string, text = "") => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), text) }
const pkg = (deps: Record<string, string>, field = "dependencies") => put("package.json", JSON.stringify({ [field]: deps }))

describe("detectMobileProject", () => {
  it("an empty folder and a plain web project are not mobile", () => {
    expect(detectMobileProject(dir)).toBe(false)
    pkg({ react: "1", next: "1" })
    expect(detectMobileProject(dir)).toBe(false)
    put("android/README.md")
    put("ios/notes.txt")
    expect(detectMobileProject(dir)).toBe(false)
  })
  it.each(["react-native", "expo", "@capacitor/core", "@ionic/react", "nativescript"])("package.json with %s", (name) => {
    pkg({ [name]: "1" }, "devDependencies")
    expect(detectMobileProject(dir)).toBe(true)
  })
  it("a broken package.json is not mobile", () => {
    put("package.json", "{nope")
    expect(detectMobileProject(dir)).toBe(false)
  })
  it.each(["app.json", "app.config.ts", "app.config.js", "pubspec.yaml", "Podfile", "Runner.xcodeproj/project.pbxproj"])("%s", (file) => {
    put(file)
    expect(detectMobileProject(dir)).toBe(true)
  })
  it("native android and ios folders need project files", () => {
    put("android/build.gradle")
    expect(detectMobileProject(dir)).toBe(true)
    rmSync(join(dir, "android"), { recursive: true })
    put("ios/App.xcworkspace/contents.xcworkspacedata")
    expect(detectMobileProject(dir)).toBe(true)
  })
  it("root build.gradle counts only with com.android.application", () => {
    put("build.gradle.kts", 'plugins { id("org.jetbrains.kotlin.jvm") }')
    expect(detectMobileProject(dir)).toBe(false)
    put("build.gradle.kts", 'plugins { id("com.android.application") }')
    expect(detectMobileProject(dir)).toBe(true)
  })
  it("a missing root is not mobile", () => expect(detectMobileProject(join(dir, "nope"))).toBe(false))
})

describe("looksLikeMobileProject cache", () => {
  it("caches per root for ten minutes", () => {
    expect(looksLikeMobileProject(dir, { now: 1000 })).toBe(false)
    put("pubspec.yaml")
    expect(looksLikeMobileProject(dir, { now: 1000 + MOBILE_DETECT_TTL_MS - 1 })).toBe(false)
    expect(looksLikeMobileProject(dir, { now: 1000 + MOBILE_DETECT_TTL_MS })).toBe(true)
  })
})
