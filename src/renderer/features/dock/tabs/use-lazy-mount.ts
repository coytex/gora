import { useEffect, useRef, useState } from "react"

/** How long a hidden «Превью» keeps its webview before it is unloaded. */
export const PREVIEW_UNLOAD_MS = 10 * 60 * 1000

/**
 * Heavy content that should exist only while it is useful: it mounts the first time `visible` turns true, and
 * unmounts after it has been hidden for `ttlMs`. Showing it again mounts it again. `onUnload` runs right before
 * the unmount, while the content is still in the DOM (to save what a remount needs, like a URL).
 */
export function useLazyMount(visible: boolean, ttlMs: number, onUnload?: () => void): boolean {
  const [mounted, setMounted] = useState(visible)
  const onUnloadRef = useRef(onUnload)
  onUnloadRef.current = onUnload

  useEffect(() => {
    if (visible) {
      setMounted(true)
      return
    }
    if (!mounted) return
    const timer = setTimeout(() => {
      onUnloadRef.current?.()
      setMounted(false)
    }, ttlMs)
    return () => clearTimeout(timer)
  }, [visible, mounted, ttlMs])

  // Visible content is mounted in the same render, without waiting for the effect.
  return visible || mounted
}

/** False until `value` has been true once, then true for good: «mount on first show, keep it». */
export function useEverTrue(value: boolean): boolean {
  const [ever, setEver] = useState(value)
  if (value && !ever) setEver(true)
  return ever || value
}
