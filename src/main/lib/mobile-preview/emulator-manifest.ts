/**
 * «Эмулятор телефона»: what to download. Google's official SDK repository lists every package with its size and a sha1 in an XML file
 * (`repository2-3.xml`, `sys-img/<tag>/sys-img2-3.xml`). This reads the stable (`channel-0`) Linux x64 pieces out of them; nothing here
 * touches the network, the caller fetches the text.
 */
import { createHash } from "node:crypto"

export const REPO_BASE = "https://dl.google.com/android/repository/"
export const REPO_MANIFEST = `${REPO_BASE}repository2-3.xml`
/** Image tags tried in order; the device runs the plain AOSP build, and Google APIs is the fallback when a release has no `default` one. */
export const SYSTEM_IMAGE_CANDIDATES = [
  { api: 35, tag: "default" },
  { api: 35, tag: "google_apis" },
  { api: 34, tag: "default" },
] as const
export const systemImageManifestUrl = (tag: string) => `${REPO_BASE}sys-img/${tag === "default" ? "android" : tag}/sys-img2-3.xml`

export interface RemoteArchive {
  /** SDK path, for example `emulator` or `system-images;android-35;default;x86_64`. */
  path: string
  /** `37.3.10`. */
  revision: string
  url: string
  size: number
  sha1: string
  license: string
}

const ALLOWED_HOSTS = new Set(["dl.google.com"])
/** Downloads only come from Google's repository host over https. */
export function isAllowedDownloadUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "https:" && ALLOWED_HOSTS.has(parsed.hostname)
  } catch {
    return false
  }
}

const tagText = (block: string, tag: string): string | null => new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(block)?.[1]?.trim() ?? null

function revisionOf(block: string): string | null {
  const revision = /<revision>([\s\S]*?)<\/revision>/.exec(block)?.[1]
  if (!revision) return null
  const major = tagText(revision, "major")
  if (!major || !/^\d+$/.test(major)) return null
  const minor = tagText(revision, "minor") ?? "0"
  const micro = tagText(revision, "micro") ?? "0"
  return [major, minor, micro].every((part) => /^\d+$/.test(part)) ? `${major}.${minor}.${micro}` : null
}

export function compareRevisions(a: string, b: string): number {
  const left = a.split(".").map(Number)
  const right = b.split(".").map(Number)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0)
    if (diff) return diff
  }
  return 0
}

/** Every stable package of `path` that has a Linux x64 archive, newest first. Several revisions of one path are normal (stable and canary). */
export function parseArchives(xml: string, path: string, baseUrl: string): RemoteArchive[] {
  const found: RemoteArchive[] = []
  for (const match of xml.matchAll(/<remotePackage\s+path="([^"]+)"[^>]*>([\s\S]*?)<\/remotePackage>/g)) {
    if (match[1] !== path) continue
    const block = match[2]!
    const channel = /<channelRef\s+ref="([^"]+)"/.exec(block)?.[1]
    if (channel !== "channel-0") continue
    const revision = revisionOf(block)
    const license = /<uses-license\s+ref="([^"]+)"/.exec(block)?.[1]
    if (!revision || !license) continue
    for (const archive of block.matchAll(/<archive>([\s\S]*?)<\/archive>/g)) {
      const body = archive[1]!
      const os = tagText(body, "host-os")
      const arch = tagText(body, "host-arch")
      if (os !== null && os !== "linux") continue
      if (arch !== null && !["x64", "x86_64", "amd64"].includes(arch)) continue
      const complete = /<complete>([\s\S]*?)<\/complete>/.exec(body)?.[1]
      if (!complete) continue
      const size = Number(tagText(complete, "size"))
      const sha1 = /<checksum\s+type="sha1">([0-9a-fA-F]{40})<\/checksum>/.exec(complete)?.[1]?.toLowerCase()
      const file = tagText(complete, "url")
      if (!Number.isFinite(size) || size <= 0 || !sha1 || !file || file.includes("..")) continue
      let url: string
      try { url = new URL(file, baseUrl).toString() } catch { continue }
      if (!isAllowedDownloadUrl(url)) continue
      found.push({ path, revision, url, size, sha1, license })
      break
    }
  }
  return found.sort((a, b) => compareRevisions(b.revision, a.revision))
}

/** The license text with this id (the Android SDK License Agreement), or null. */
export function parseLicense(xml: string, id: string): string | null {
  const match = new RegExp(`<license\\s+id="${id.replace(/[^\w-]/g, "")}"[^>]*>([\\s\\S]*?)</license>`).exec(xml)
  return match ? decodeXml(match[1]!).trim() : null
}

function decodeXml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
}

export const licenseHash = (text: string): string => createHash("sha256").update(text).digest("hex")

export interface InstallPlan {
  platformTools: RemoteArchive
  emulator: RemoteArchive
  systemImage: RemoteArchive
  /** `android-35`, `default`: where the system image is placed (the device container mounts one fixed folder). */
  systemImageTag: string
  licenseId: string
  licenseText: string
}

export class ManifestError extends Error {}

/** The three archives to install from the two manifests; throws when one is missing (Google moved things). */
export function planInstall(repoXml: string, systemImageXmls: Array<{ tag: string; api: number; xml: string }>): InstallPlan {
  const platformTools = parseArchives(repoXml, "platform-tools", REPO_BASE)[0]
  const emulator = parseArchives(repoXml, "emulator", REPO_BASE)[0]
  if (!platformTools || !emulator) throw new ManifestError("emulator or platform-tools missing from the repository list")
  let systemImage: RemoteArchive | undefined
  let tag = ""
  for (const candidate of SYSTEM_IMAGE_CANDIDATES) {
    const source = systemImageXmls.find((item) => item.tag === candidate.tag && item.api === candidate.api)
    if (!source) continue
    const archive = parseArchives(source.xml, `system-images;android-${candidate.api};${candidate.tag};x86_64`, systemImageManifestUrl(candidate.tag))[0]
    if (archive) { systemImage = archive; tag = candidate.tag; break }
  }
  if (!systemImage) throw new ManifestError("no x86_64 system image in the repository list")
  const licenseIds = new Set([platformTools.license, emulator.license, systemImage.license])
  if (licenseIds.size !== 1) throw new ManifestError("the pieces need different licences")
  const licenseId = [...licenseIds][0]!
  const licenseText = parseLicense(repoXml, licenseId)
  if (!licenseText) throw new ManifestError(`licence ${licenseId} text missing`)
  return { platformTools, emulator, systemImage, systemImageTag: tag, licenseId, licenseText }
}
