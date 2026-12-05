import { useSyncExternalStore } from "react"

/**
 * Which form field has focus, for the picture beside it: on the «Подключите сервер» screen the matching line of the
 * sample hosting email is highlighted. A one-value store (there is one wizard window); fields set it, the picture reads it.
 */
let current: string | null = null
const listeners = new Set<() => void>()

export function setWizardFocus(key: string | null): void {
  if (current === key) return
  current = key
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

export function useWizardFocus(): string | null {
  return useSyncExternalStore(subscribe, () => current, () => null)
}

/** Props that report a field's focus under `key` (blur clears it). */
export function focusProps(key: string): { onFocus: () => void; onBlur: () => void } {
  return { onFocus: () => setWizardFocus(key), onBlur: () => setWizardFocus(null) }
}
