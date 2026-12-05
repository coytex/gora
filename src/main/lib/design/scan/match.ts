/** Pairs scan routes with design screens: by source file within the app, then by app and route shape, then by source file across apps. Pure, never throws. */
import type { ScanRoute } from "../../../../shared/design-scan"
import type { DesignScreen } from "../../../../shared/design"
import { routeShape } from "./keys"

/** The app id of a screen key (`screen:web/orders.list` -> `web`); "" when the key has no app part. */
export function appOfScreenKey(screenKey: string): string {
  const m = /^screen:([^/@]+)\//.exec(screenKey)
  return m ? m[1]! : ""
}

const normPath = (p: string): string => p.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "")

/** Equal, or one ends with the other at a segment boundary (a design file path may omit the app dir of a monorepo). */
function sameFile(a: string, b: string): boolean {
  const x = normPath(a), y = normPath(b)
  if (!x || !y) return false
  return x === y || x.endsWith("/" + y) || y.endsWith("/" + x)
}

export function matchRoutesToScreens(routes: readonly ScanRoute[], screens: readonly DesignScreen[]): Map<string, string> {
  const out = new Map<string, string>()
  try {
    const rs = [...routes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const ss = [...screens].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const usedScreens = new Set<string>()
    // pass 1: the same file in the same app (a design path may omit the app dir of a monorepo, so a suffix counts)
    for (const r of rs) {
      const hit = ss.find((s) => !usedScreens.has(s.key) && appOfScreenKey(s.key) === r.app && !!s.source?.file && !!r.file && sameFile(s.source.file, r.file))
      if (hit) { out.set(r.id, hit.key); usedScreens.add(hit.key) }
    }
    // pass 2: same app and route shape
    for (const r of rs) {
      if (out.has(r.id)) continue
      const shape = routeShape(r.route)
      const hit = ss.find((s) => !usedScreens.has(s.key) && appOfScreenKey(s.key) === r.app && routeShape(s.route) === shape)
      if (hit) { out.set(r.id, hit.key); usedScreens.add(hit.key) }
    }
    // pass 3: the same file in another app id (the design names its app differently from the scan): only what is left over
    for (const r of rs) {
      if (out.has(r.id)) continue
      const hit = ss.find((s) => !usedScreens.has(s.key) && !!s.source?.file && !!r.file && sameFile(s.source.file, r.file))
      if (hit) { out.set(r.id, hit.key); usedScreens.add(hit.key) }
    }
  } catch { /* a malformed input yields what was matched so far */ }
  return out
}
