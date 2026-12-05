/**
 * One compact notice at the top of the page for the PWA («Доступна новая версия», «Установить Gora»). Plain DOM: it has to
 * work before React and on the login page. Colours come from the app's own CSS variables with light fallbacks.
 */
import { ts } from "../shell-i18n"

const STYLE_ID = "gora-pwa-banner-style"

const CSS = `
.gora-pwa-banner{position:fixed;z-index:2147483000;left:0;right:0;margin-inline:auto;width:fit-content;top:max(10px,env(safe-area-inset-top));display:flex;align-items:center;gap:10px;max-width:min(440px,calc(100vw - 20px));padding:8px 8px 8px 12px;border-radius:10px;border:1px solid hsl(var(--border,220 8% 80%));background:hsl(var(--popover,var(--background,0 0% 100%)));color:hsl(var(--foreground,220 10% 14%));font:13px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 6px 24px rgb(0 0 0/.18)}
.gora-pwa-banner span{flex:1;min-width:0}
.gora-pwa-banner button{font:inherit;cursor:pointer;border-radius:7px;min-height:30px;padding:0 10px;border:1px solid hsl(var(--border,220 8% 80%));background:transparent;color:inherit}
.gora-pwa-banner button[data-primary]{background:hsl(var(--primary,217 91% 52%));border-color:transparent;color:hsl(var(--primary-foreground,0 0% 100%))}
.gora-pwa-banner button[data-close]{border-color:transparent;padding:0 8px;font-size:16px;line-height:1;opacity:.7}
@media (pointer:coarse){.gora-pwa-banner button{min-height:44px;min-width:44px}}
`

export interface BannerOptions {
  id: string
  text: string
  /** Primary action; omit for a text-only hint. */
  action?: { label: string; run: () => void }
  onClose?: () => void
}

export function showBanner(options: BannerOptions, doc: Document = document): () => void {
  doc.getElementById(`gora-pwa-${options.id}`)?.remove()
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement("style")
    style.id = STYLE_ID
    style.textContent = CSS
    doc.head.appendChild(style)
  }
  const root = doc.createElement("div")
  root.id = `gora-pwa-${options.id}`
  root.className = "gora-pwa-banner"
  root.setAttribute("role", "status")
  const text = doc.createElement("span")
  text.textContent = options.text
  root.appendChild(text)
  const close = () => root.remove()
  if (options.action) {
    const primary = doc.createElement("button")
    primary.type = "button"
    primary.dataset.primary = ""
    primary.textContent = options.action.label
    primary.addEventListener("click", () => {
      options.action!.run()
    })
    root.appendChild(primary)
  }
  const x = doc.createElement("button")
  x.type = "button"
  x.dataset.close = ""
  x.setAttribute("aria-label", ts("pwa.close"))
  x.textContent = "×"
  x.addEventListener("click", () => {
    close()
    options.onClose?.()
  })
  root.appendChild(x)
  doc.body.appendChild(root)
  return close
}
