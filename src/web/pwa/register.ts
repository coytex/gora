/**
 * Browser side of the PWA: registers the service worker (production builds, secure contexts only), offers «Обновить»
 * when a new worker is waiting, offers «Установить» (Chromium prompt, or the iOS hint), and keeps the browser's
 * theme-color in step with the app's light/dark class. Called once from src/web/main.tsx; never throws.
 */
import { showBanner } from "./banner"
import { THEME_COLORS } from "./manifest"
import { detectInstallMode, dismissedRecently } from "./install"
import { ts } from "../shell-i18n"

const DISMISS_KEY = "gora.pwa.install-dismissed"
const UPDATE_CHECK_MS = 30 * 60 * 1000
const FOCUS_CHECK_MIN_MS = 5 * 60 * 1000

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>
}

function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true
}

function readDismissed(): number | null {
  try {
    const raw = localStorage.getItem(DISMISS_KEY)
    return raw ? Number(raw) : null
  } catch {
    return null
  }
}

function offerInstall(prompt: InstallPromptEvent | null): void {
  const mode = detectInstallMode({
    standalone: isStandalone(),
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    hasPrompt: prompt !== null,
  })
  if (mode === "none" || dismissedRecently(readDismissed(), Date.now())) return
  const remember = () => {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()))
    } catch {
      /* private mode: the banner may come back next visit */
    }
  }
  if (mode === "prompt" && prompt) {
    const close = showBanner({
      id: "install",
      text: ts("pwa.install"),
      action: {
        label: ts("pwa.installAction"),
        run: () => {
          void prompt.prompt().then(() => prompt.userChoice).then((choice) => {
            if (choice.outcome === "accepted") close()
            else remember()
          })
        },
      },
      onClose: remember,
    })
    return
  }
  showBanner({ id: "install", text: ts("pwa.installIos"), onClose: remember })
}

function offerUpdate(waiting: ServiceWorker): void {
  showBanner({
    id: "update",
    text: ts("pwa.update"),
    action: {
      label: ts("pwa.updateAction"),
      run: () => {
        navigator.serviceWorker.addEventListener("controllerchange", () => window.location.reload(), { once: true })
        waiting.postMessage({ type: "SKIP_WAITING" })
      },
    },
  })
}

function watchTheme(): void {
  const apply = () => {
    let meta = document.getElementById("gora-theme-color") as HTMLMetaElement | null
    if (!meta) {
      meta = document.createElement("meta")
      meta.id = "gora-theme-color"
      meta.name = "theme-color"
      // First in the head: the browser uses the first theme-color that matches.
      document.head.insertBefore(meta, document.head.firstChild)
    }
    meta.content = document.documentElement.classList.contains("dark") ? THEME_COLORS.dark : THEME_COLORS.light
  }
  apply()
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
}

export function startPwa(base: string = import.meta.env.BASE_URL): void {
  try {
    watchTheme()
    let prompt: InstallPromptEvent | null = null
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault()
      prompt = event as InstallPromptEvent
      offerInstall(prompt)
    })
    window.addEventListener("appinstalled", () => document.getElementById("gora-pwa-install")?.remove())
    // iOS has no install event: show the hint once the app has had a moment to draw.
    window.setTimeout(() => {
      if (!prompt) offerInstall(null)
    }, 4000)
    // A lazy chunk of a build that was replaced is gone from the server: the page is stale, not broken.
    window.addEventListener("vite:preloadError", (event) => {
      event.preventDefault()
      showBanner({ id: "stale", text: ts("pwa.stale"), action: { label: ts("pwa.updateAction"), run: () => window.location.reload() } })
    })
    if (!import.meta.env.PROD || !("serviceWorker" in navigator) || !window.isSecureContext) return
    void navigator.serviceWorker
      .register(`${base}sw.js`, { scope: base, updateViaCache: "none" })
      .then((registration) => {
        if (registration.waiting && navigator.serviceWorker.controller) offerUpdate(registration.waiting)
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing
          worker?.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) offerUpdate(worker)
          })
        })
        window.setInterval(() => void registration.update().catch(() => undefined), UPDATE_CHECK_MS)
        let lastCheck = Date.now()
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState !== "visible" || Date.now() - lastCheck < FOCUS_CHECK_MIN_MS) return
          lastCheck = Date.now()
          void registration.update().catch(() => undefined)
        })
      })
      .catch((error) => console.warn("[pwa] service worker not registered:", error))
  } catch (error) {
    console.warn("[pwa] start failed:", error)
  }
}
