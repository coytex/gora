/**
 * Crash-loop guard for persisted UI state.
 *
 * A render crash that depends on something the app restores at startup (dock layout, preview viewport, the last
 * opened chat) comes back on every reload and the window never recovers. The guard counts crashes that happen right
 * after the page started; when the same startup crashes twice in a row, the next start drops that restored UI state
 * and says so. A page that stays up past the startup window clears the count.
 */
export type CrashStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">

export const CRASH_RECORD_KEY = "gora:render-crash"
/** A crash this soon after the page started counts as a startup crash. */
export const STARTUP_WINDOW_MS = 30_000
/** Startup crashes in a row before the restored UI state is dropped. */
export const CRASHES_BEFORE_RESET = 2

/**
 * Persisted UI state that may decide what renders at startup: the dock layouts (both generations), the preview
 * viewport per project, the last opened chat and project. Keys carry profile and window prefixes, so match the tail.
 */
const UI_STATE_KEYS = ["gora:dock:v1", "gora:dock:v2", "agents:previewViewports", "agents:selectedChatId", "agents:selectedProject"] as const
const isUiStateKey = (key: string) => UI_STATE_KEYS.some((name) => key === name || key.endsWith(`:${name}`))

interface CrashRecord { count: number; at: number }

function readRecord(storage: CrashStorage): CrashRecord {
  try {
    const parsed = JSON.parse(storage.getItem(CRASH_RECORD_KEY) ?? "null") as Partial<CrashRecord> | null
    if (parsed && Number.isFinite(parsed.count) && Number.isFinite(parsed.at)) return { count: Math.max(0, Math.floor(parsed.count as number)), at: parsed.at as number }
  } catch { /* A damaged record counts as no crashes. */ }
  return { count: 0, at: 0 }
}

export function createCrashGuard(storage: CrashStorage | null, now: () => number = Date.now) {
  let crashedThisPage = false
  const safe = <T,>(run: (s: CrashStorage) => T, fallback: T): T => {
    if (!storage) return fallback
    try { return run(storage) } catch { return fallback }
  }
  return {
    /** `uptimeMs`: how long the page had been running when the crash happened. Returns the startup-crash count. */
    recordCrash(uptimeMs: number): number {
      crashedThisPage = true
      return safe((s) => {
        const count = uptimeMs < STARTUP_WINDOW_MS ? readRecord(s).count + 1 : 1
        s.setItem(CRASH_RECORD_KEY, JSON.stringify({ count, at: now() } satisfies CrashRecord))
        return count
      }, 0)
    },
    /** At startup: when the last starts crashed in a row, remove the restored UI state. Returns the removed keys. */
    resetIfLooping(): string[] | null {
      return safe((s) => {
        if (readRecord(s).count < CRASHES_BEFORE_RESET) return null
        const removed: string[] = []
        for (let i = s.length - 1; i >= 0; i--) {
          const key = s.key(i)
          if (key && isUiStateKey(key)) removed.push(key)
        }
        for (const key of removed) s.removeItem(key)
        s.removeItem(CRASH_RECORD_KEY)
        return removed
      }, null)
    },
    /** The page survived the startup window without a crash: the streak is over. */
    markHealthy(): void {
      if (crashedThisPage) return
      safe((s) => { s.removeItem(CRASH_RECORD_KEY) }, undefined)
    },
    pending(): number { return safe((s) => readRecord(s).count, 0) },
  }
}

export type CrashGuard = ReturnType<typeof createCrashGuard>

function pageStorage(): CrashStorage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage } catch { return null }
}

/** The guard of this window (persists in localStorage, shared by the root and the content boundary). */
export const renderCrashGuard: CrashGuard = createCrashGuard(pageStorage())

export const pageUptimeMs = (): number => (typeof performance === "undefined" ? 0 : performance.now())
