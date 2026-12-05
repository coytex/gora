// Why Did You Render - MUST be first import (before React).
// The module only pulls in the library in DEV (dynamic import); in prod it is empty.
import "./wdyr"

import ReactDOM from "react-dom/client"
import { trpcClient } from "./lib/trpc"
import { createRuntimeTargetTransport, loadRuntimeTarget } from "./lib/runtime-target"
import { carryOverTransferredProfile } from "./lib/profile-carryover"
import { createRendererBoot } from "./lib/boot-recovery"
import "./styles/globals.css"
import { dismissSplash } from "./lib/dismiss-splash"

// Preload shiki highlighter for diff view (prevents delay when opening diff
// sidebar). Creating it (12 grammars, 7 themes, WASM) is expensive, so defer
// until the browser is idle instead of competing with the first render.
const schedulePreloadDiffHighlighter = () => {
  const run = () => {
    void import("./lib/themes/diff-view-highlighter")
      .then((m) => m.preloadDiffHighlighter())
      .catch((err) => {
        console.warn("[preloadDiffHighlighter] Failed to load module:", err)
      })
  }
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 5000 })
  } else {
    setTimeout(run, 2000)
  }
}
schedulePreloadDiffHighlighter()

// Suppress ResizeObserver loop error - this is a non-fatal browser warning
// that can occur when layout changes trigger observation callbacks
// Common with virtualization libraries and diff viewers
const resizeObserverErr = /ResizeObserver loop/

// Suppress a benign xterm WebGL/Canvas race: a queued render frame can read
// `_renderService.dimensions` after the terminal is disposed or while its
// container is still zero-sized (e.g. a collapsing sidebar), throwing
// "Cannot read properties of undefined (reading 'dimensions')" ASYNCHRONOUSLY
// — outside our try/catch around fit(). It's non-fatal; the renderer recovers
// on the next fit/resize. Scope strictly to xterm renderer stacks so we never
// mask an unrelated app error.
const xtermDimensionsErr = /reading 'dimensions'/
const isXtermRendererStack = (stack?: string | null) =>
  !!stack &&
  /(addon-webgl|addon-canvas|@xterm|xterm|RenderService|BaseRenderLayer|renderRows)/i.test(
    stack,
  )
const isSuppressibleError = (
  message?: string | null,
  stack?: string | null,
): boolean => {
  if (message && resizeObserverErr.test(message)) return true
  if (message && xtermDimensionsErr.test(message) && isXtermRendererStack(stack))
    return true
  return false
}

// Handle both error event and unhandledrejection
window.addEventListener("error", (e) => {
  if (isSuppressibleError(e.message, e.error?.stack)) {
    e.stopImmediatePropagation()
    e.preventDefault()
    return false
  }
})

window.addEventListener("unhandledrejection", (e) => {
  const reason = e.reason as { message?: string; stack?: string } | undefined
  if (isSuppressibleError(reason?.message, reason?.stack)) {
    e.preventDefault()
  }
})

// Also override window.onerror for broader coverage
const originalOnError = window.onerror
window.onerror = (message, source, lineno, colno, error) => {
  if (
    typeof message === "string" &&
    isSuppressibleError(message, error?.stack)
  ) {
    return true // Suppress the error
  }
  if (originalOnError) {
    return originalOnError(message, source, lineno, colno, error)
  }
  return false
}

const rootElement = document.getElementById("root")
let boot: ReturnType<typeof createRendererBoot> | undefined
const root = rootElement ? ReactDOM.createRoot(rootElement, {
  // React's default handlers print the original error/stack. Keep boot metadata finite.
  onCaughtError: (error, info) => console.error("[render-caught]", (error as Error)?.stack ?? error, info?.componentStack),
  onUncaughtError: (error, info) => {
    console.error("[render-crash]", (error as Error)?.stack ?? error, info?.componentStack)
    boot?.failRender(error)
  },
  onRecoverableError: (error, info) => {
    const cause = (error as { cause?: Error })?.cause
    console.error("[render-recoverable]", cause?.stack ?? (error as Error)?.stack ?? error, info?.componentStack)
  },
}) : null

/**
 * Resolve the runtime target BEFORE importing the app: persisted atoms read
 * their profile-scoped storage keys at module evaluation, so the profile key
 * must be known first (server-runtime slice S10, plan §6.3).
 */
if (root) {
  boot = createRendererBoot({
    loadTarget: async () => {
      const status = await loadRuntimeTarget(createRuntimeTargetTransport(trpcClient))
      // Keep the verified transfer's one-time UI carry-over ahead of App imports.
      try { carryOverTransferredProfile(status) }
      catch { console.warn("[main] profile carry-over failed") }
    },
    loadApp: () => import("./App"),
    loadLifecycle: () => import("./features/diary/document-lifecycle"),
    render: (node) => root.render(node),
  })
  void boot.start()
  dismissSplash()
}
