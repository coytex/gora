/**
 * The element the preview's page loads into: Electron's <webview> in the desktop app. The web build swaps this module for
 * `src/web/preview/web-frame.tsx` (a sandboxed iframe with the same imperative surface), see `vite.web.config.ts`.
 */

/**
 * Minimal typed handle for Electron's <webview> tag. We attach event
 * listeners imperatively via a ref since <webview> events are DOM events.
 */
export type WebviewElement = HTMLElement & {
  src: string
  reload: () => void
  stop: () => void
  goBack: () => void
  goForward: () => void
  canGoBack: () => boolean
  canGoForward: () => boolean
  getURL: () => string
  loadURL: (url: string) => Promise<void>
}

// Cast the intrinsic "webview" element to a typed FC to avoid JSX typing noise. No `allowpopups`: the main
// process decides what a page may open (src/main/lib/preview-host/guard.ts), and only for the project's own partition.
export const Webview = "webview" as unknown as React.FC<
  React.HTMLAttributes<HTMLElement> & {
    ref?: React.Ref<WebviewElement>
    src?: string
    partition?: string
  }
>
