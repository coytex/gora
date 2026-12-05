import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ManifestError, REPO_BASE, compareRevisions, isAllowedDownloadUrl, parseArchives, parseLicense, planInstall } from "../emulator-manifest"

const read = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8")
const repo = read("repository2-3.xml")
const android = read("sys-img-android.xml")
const googleApis = read("sys-img-google_apis.xml")

describe("Google repository list", () => {
  it("takes the stable emulator, not the canary one", () => {
    const [newest] = parseArchives(repo, "emulator", REPO_BASE)
    expect(newest).toMatchObject({ revision: "37.3.10", license: "android-sdk-license" })
    expect(newest!.url).toBe("https://dl.google.com/android/repository/emulator-linux_x64-" + newest!.url.split("-").pop())
    expect(newest!.sha1).toMatch(/^[0-9a-f]{40}$/)
    expect(newest!.size).toBeGreaterThan(100_000_000)
    expect(newest!.url).toContain("linux")
  })

  it("plans the three archives and the licence from the lists", () => {
    const plan = planInstall(repo, [{ tag: "default", api: 35, xml: android }, { tag: "google_apis", api: 35, xml: googleApis }])
    expect(plan.platformTools.url).toContain("platform-tools_r")
    expect(plan.systemImage).toMatchObject({ path: "system-images;android-35;default;x86_64", url: "https://dl.google.com/android/repository/sys-img/android/x86_64-35_r02.zip" })
    expect(plan.systemImageTag).toBe("default")
    expect(plan.licenseText).toContain("License Agreement")
  })

  it("falls back to Google APIs when there is no default image, and refuses when nothing fits", () => {
    expect(planInstall(repo, [{ tag: "google_apis", api: 35, xml: googleApis }]).systemImageTag).toBe("google_apis")
    expect(() => planInstall(repo, [])).toThrow(ManifestError)
    expect(() => planInstall("<x/>", [{ tag: "default", api: 35, xml: android }])).toThrow(ManifestError)
  })

  it("compares revisions numerically and parses the licence", () => {
    expect(compareRevisions("37.3.10", "37.3.9")).toBeGreaterThan(0)
    expect(compareRevisions("2.0.0", "2.0.0")).toBe(0)
    expect(parseLicense(repo, "android-sdk-license")).toContain("Introduction")
    expect(parseLicense(repo, "nope")).toBeNull()
  })

  it("downloads only come from Google's repository host over https", () => {
    expect(isAllowedDownloadUrl("https://dl.google.com/android/repository/x.zip")).toBe(true)
    expect(isAllowedDownloadUrl("http://dl.google.com/android/repository/x.zip")).toBe(false)
    expect(isAllowedDownloadUrl("https://evil.example/dl.google.com/x.zip")).toBe(false)
    expect(isAllowedDownloadUrl("https://dl.google.com.evil.example/x.zip")).toBe(false)
  })

  it("a list entry pointing at another host or a parent folder is dropped", () => {
    const evil = repo.replace(/<url>emulator-linux_x64-\d+\.zip<\/url>/g, "<url>https://evil.example/e.zip</url>")
    expect(parseArchives(evil, "emulator", REPO_BASE)).toEqual([])
  })
})
