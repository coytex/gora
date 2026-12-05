/**
 * The desktop's picture taker for «Результаты»: a hidden page, never the visible preview, loopback addresses only.
 * The Electron entry installs the real one (src/main/windows/preview-snapper.ts); a server has none. This file
 * holds what does not need Electron: the address rule, the pair of pictures and where they differ.
 */
import { SHOT_SIZES, SHOT_WIDTH, type ShotRegions, type ShotSize } from "../../../shared/preview-results"
import { diffRegions, type Bitmap } from "./shot-diff"

export interface SnapImage {
  png: Buffer
  bitmap: Bitmap
  /** The page's title once it loaded. */
  title?: string
}

export type SnapFn = (url: string, width: number) => Promise<SnapImage>

let snapFn: SnapFn | null = null

export function installSnapper(fn: SnapFn): void {
  snapFn = fn
}

export function snapperAvailable(): boolean {
  return snapFn !== null
}

/** Only the proxy and dev servers on this machine: `http://127.0.0.1|localhost|[::1]:<port>/...`. */
export function isLoopbackHttp(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(parsed.hostname) && parsed.port !== ""
  } catch {
    return false
  }
}

export interface SnapPairResult {
  shots: Partial<Record<`${"before" | "after"}-${ShotSize}`, string>>
  regions: Partial<Record<ShotSize, ShotRegions>>
}

/** Both sites at both widths (one after the other), PNGs as base64 and the differing regions. */
export async function snapPair(urls: { before: string; after: string }, take: SnapFn | null = snapFn, hooks: { yieldToLoop?: () => Promise<void> } = {}): Promise<SnapPairResult> {
  if (!take) throw new Error("no picture taker")
  if (!isLoopbackHttp(urls.before) || !isLoopbackHttp(urls.after)) throw new Error("not a local address")
  const out: SnapPairResult = { shots: {}, regions: {} }
  for (const size of SHOT_SIZES) {
    const before = await take(urls.before, SHOT_WIDTH[size])
    const after = await take(urls.after, SHOT_WIDTH[size])
    // Pixel work between pictures: let the process answer others first
    await hooks.yieldToLoop?.()
    out.shots[`before-${size}`] = before.png.toString("base64")
    out.shots[`after-${size}`] = after.png.toString("base64")
    out.regions[size] = diffRegions(before.bitmap, after.bitmap)
  }
  return out
}

/** One local page at one width (an agent's own screenshot): PNG as base64 and the page's title. */
export async function snapSingle(url: string, width: number, take: SnapFn | null = snapFn): Promise<{ png: string; title: string }> {
  if (!take) throw new Error("no picture taker")
  if (!isLoopbackHttp(url)) throw new Error("not a local address")
  const image = await take(url, width)
  return { png: image.png.toString("base64"), title: image.title ?? "" }
}
