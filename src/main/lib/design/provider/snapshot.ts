/**
 * A page from a design plugin is only ever drawn, never run: the headless browser starts with scripts off, a Content-Security-Policy
 * in the document, and a request filter that lets through only fonts and images of public hosts. The same page goes to the editor
 * in an iframe with `sandbox=""` (no script, no same-origin) and the same policy.
 */
import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import { captureDetailed, findBrowser, isPublicAddress, type BrowserInstall } from "../../chat-files/screenshot-tool"
import { DESIGN_DEVICES, type DesignDevice } from "../../../../shared/plugin-ext"

export const MAX_SHOT_BYTES = 8 * 1024 * 1024
const POLICY = "default-src 'none'; img-src https: data:; font-src https: data:; style-src 'unsafe-inline' https:; media-src https: data:; base-uri 'none'; form-action 'none'"

/**
 * The page with the policy as the FIRST markup of the document (never found by matching tags inside the page, where a comment,
 * a script string or `<header>` could take the place of `<head>`). Refresh redirects and `<base>` are removed.
 */
export function withPolicy(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`
  const body = html.replace(/^\uFEFF/, "").replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "").replace(/<base\b[^>]*>/gi, "")
  const doctype = /^\s*<!doctype[^>]*>/i.exec(body)
  return doctype ? `${doctype[0]}${meta}${body.slice(doctype[0].length)}` : `<!doctype html>${meta}${body}`
}

export async function publicHost(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, "")
  try {
    const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((entry) => entry.address)
    return addresses.length > 0 && addresses.every(isPublicAddress)
  } catch { return false }
}

export interface Shots { shot: Buffer; thumb: Buffer }
export type CaptureFn = (html: string, device: DesignDevice) => Promise<Shots>

/** Full-page picture (as tall as the page, up to 4000 px, and under the canvas image limit) and a thumbnail of the first screen. */
export const captureShots: CaptureFn = async (html, device) => {
  const browser: BrowserInstall | null = findBrowser()
  if (!browser) throw new Error("no headless browser is installed on this machine")
  const { w, h } = DESIGN_DEVICES[device]
  const page = withPolicy(html)
  const base = { target: { kind: "html" as const, html: page }, width: w, allowFile: () => false, isAllowedUrlHost: publicHost, timeoutMs: 60_000, disableScripts: true }
  let shot: Buffer | null = null
  for (const max of [4000, 2400, 1200]) {
    const { png } = await captureDetailed({ ...base, height: h, fullPage: true, minHeight: h, maxHeight: max }, browser)
    shot = png
    if (png.length <= MAX_SHOT_BYTES) break
  }
  const { png: thumb } = await captureDetailed({ ...base, height: h, fullPage: false }, browser)
  return { shot: shot!, thumb }
}

/** Width and height of a PNG from its header. */
export function pngSize(png: Uint8Array): { w: number; h: number } | null {
  if (png.length < 24 || png[0] !== 0x89 || png[1] !== 0x50) return null
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { w: view.getUint32(16), h: view.getUint32(20) }
}
