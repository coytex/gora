interface StartupWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  focus(): void
}

/** Runtime/router readiness, separate from renderer painting. An early second
 * launch must not create an IPC window against a half-initialized runtime. */
export function createStartupWindowLifecycle<T extends StartupWindow>(options: {
  getWindows(): readonly T[]
  createWindow(): T
}) {
  let ready = false
  let pendingFocus = false
  const focusOrCreate = (initial?: T) => {
    const window = initial && !initial.isDestroyed()
      ? initial
      : options.getWindows().find(window => !window.isDestroyed())
    if (window) {
      if (window.isMinimized()) window.restore()
      window.focus()
    } else {
      options.createWindow()
    }
  }
  return {
    onSecondInstance() {
      if (!ready) {
        pendingFocus = true
        return
      }
      focusOrCreate()
    },
    markReady(initial: T) {
      if (ready) return
      ready = true
      if (pendingFocus) {
        pendingFocus = false
        focusOrCreate(initial)
      }
    },
  }
}
