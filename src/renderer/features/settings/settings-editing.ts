import { useEffect } from "react"
import { translate } from "../../lib/i18n"

const dirtyForms = new Set<string>()
let confirmExit: (() => boolean) | null = null
let origin: HTMLElement | null = null
let focusRevision = 0
export function rememberSettingsOrigin() {
  focusRevision++
  origin = typeof document === "undefined" ? null : document.activeElement as HTMLElement | null
}
export function restoreSettingsOrigin() {
  const element = origin
  origin = null
  const revision = ++focusRevision
  if (typeof requestAnimationFrame !== "function") return
  requestAnimationFrame(() => {
    if (revision !== focusRevision) return
    const target = element?.isConnected ? element : document.querySelector<HTMLElement>('.gora-document-rail button[aria-current="page"]')
    target?.focus({ preventScroll: true })
  })
}
export function reportSettingsDirty(id: string, dirty: boolean) { dirty ? dirtyForms.add(id) : dirtyForms.delete(id) }
export function hasSettingsDrafts() { return dirtyForms.size > 0 }
export function clearSettingsDrafts() { dirtyForms.clear() }
export function setSettingsExitConfirmation(confirm: (() => boolean) | null) { confirmExit = confirm }
export function requestSettingsExit(): boolean {
  if (!hasSettingsDrafts()) return true
  const accepted = confirmExit?.() ?? (typeof window !== "undefined" && window.confirm(translate("settings.editing.unsavedConfirm")))
  if (accepted) clearSettingsDrafts()
  return !!accepted
}
/** Composite forms report dirty state; values and credentials stay in their own component memory. */
export function useSettingsFormDirty(id: string, dirty: boolean) {
  useEffect(() => { reportSettingsDirty(id, dirty); return () => reportSettingsDirty(id, false) }, [id, dirty])
}
