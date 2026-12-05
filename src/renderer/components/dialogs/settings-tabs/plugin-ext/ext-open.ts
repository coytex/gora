import { isWebBuild } from "../../../../lib/utils/platform"

/** Opens an address in the system browser (desktop) or a new tab (web). Only https (or http on this machine, for a provider in development). */
export function openExternalUrl(url: string): void {
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(url)) return
  const api = (window as { desktopApi?: { openExternal?: (url: string) => Promise<void> } }).desktopApi
  if (!isWebBuild() && api?.openExternal) { void api.openExternal(url); return }
  window.open(url, "_blank", "noopener,noreferrer")
}

/** What `authBegin` is asked for: the desktop listens on its loopback, a page comes back to its own origin. */
export function authRedirect(): { redirect: "loopback" | "web"; origin?: string } {
  return isWebBuild() ? { redirect: "web", origin: window.location.origin } : { redirect: "loopback" }
}

/** A .zip can be sent from a page (the resumable /uploads API); the desktop installs from a link. */
export const canUploadZip = (): boolean => isWebBuild()

export async function uploadPluginZip(file: File): Promise<string> {
  const [{ uploadFile }, { webFetch }] = await Promise.all([import("../../../../../web/files/uploader"), import("../../../../../web/fetch")])
  const asset = await uploadFile(file, { kind: "plugin-zip", ownerType: "plugin", ownerId: "ext", name: file.name }, { fetch: (path, init) => webFetch(path, init) })
  return asset.id
}
