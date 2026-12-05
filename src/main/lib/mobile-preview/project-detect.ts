/**
 * Does a project root look like a mobile app? The mobile_* tools and their guide are offered only for such projects (or where a
 * phone is already running), so web tasks, hub turns and compact engines do not carry them. Cheap sync checks on the root,
 * cached per root for ten minutes. Generic: no project names.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

export const MOBILE_DETECT_TTL_MS = 10 * 60_000

const MOBILE_DEPENDENCY = /^(react-native|expo|@capacitor\/core|nativescript|@nativescript\/core|@ionic\/.+)$/
const ANDROID_FILES = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "app/build.gradle", "app/build.gradle.kts", "AndroidManifest.xml", "app/src/main/AndroidManifest.xml"]

export interface MobileDetectFs {
  exists(path: string): boolean
  list(path: string): string[]
  read(path: string, maxBytes: number): string | null
}

const realFs: MobileDetectFs = {
  exists: (path) => existsSync(path),
  list: (path) => { try { return readdirSync(path) } catch { return [] } },
  read: (path, maxBytes) => {
    try {
      if (statSync(path).size > maxBytes) return null
      return readFileSync(path, "utf8")
    } catch { return null }
  },
}

function packageJsonIsMobile(text: string | null): boolean {
  if (!text) return false
  try {
    const json = JSON.parse(text) as Record<string, unknown>
    return ["dependencies", "devDependencies", "peerDependencies"].some((field) => {
      const deps = json[field]
      return !!deps && typeof deps === "object" && Object.keys(deps).some((name) => MOBILE_DEPENDENCY.test(name))
    })
  } catch { return false }
}

export function detectMobileProject(root: string, fs: MobileDetectFs = realFs): boolean {
  const top = fs.list(root)
  if (top.includes("pubspec.yaml") || top.includes("Podfile")) return true
  if (top.some((name) => name === "app.json" || /^app\.config\.[a-z]+$/i.test(name))) return true
  if (top.some((name) => name.endsWith(".xcodeproj"))) return true
  if (packageJsonIsMobile(fs.read(join(root, "package.json"), 1_000_000))) return true
  const gradle = ["build.gradle", "build.gradle.kts"].map((name) => fs.read(join(root, name), 200_000)).find((text) => text && /com\.android\.application/.test(text))
  if (gradle) return true
  if (top.includes("android") && ANDROID_FILES.some((file) => fs.exists(join(root, "android", file)))) return true
  if (top.includes("ios") && (fs.list(join(root, "ios")).some((name) => name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace") || name === "Podfile") )) return true
  return false
}

const cache = new Map<string, { at: number; value: boolean }>()

export function looksLikeMobileProject(root: string, options: { now?: number; fs?: MobileDetectFs } = {}): boolean {
  const now = options.now ?? Date.now()
  const hit = cache.get(root)
  if (hit && now - hit.at < MOBILE_DETECT_TTL_MS) return hit.value
  let value = false
  try { value = detectMobileProject(root, options.fs) } catch { value = false }
  cache.set(root, { at: now, value })
  if (cache.size > 200) for (const key of cache.keys()) { cache.delete(key); if (cache.size <= 100) break }
  return value
}

export function resetMobileDetectCacheForTests(): void { cache.clear() }
