/** Web app manifest of the Gora web version. Pure: the Vite plugin serialises it into manifest.webmanifest. */

export const THEME_COLORS = { light: "#ffffff", dark: "#202226" } as const

export interface ManifestIcon {
  src: string
  sizes: string
  type: "image/png"
  purpose: "any" | "maskable"
}

export interface WebManifest {
  id: string
  name: string
  short_name: string
  description: string
  lang: string
  dir: "ltr"
  start_url: string
  scope: string
  display: "standalone"
  display_override: string[]
  orientation: "any"
  background_color: string
  theme_color: string
  categories: string[]
  prefer_related_applications: false
  icons: ManifestIcon[]
}

/** `base` is the URL path the app is served under: "/" (dev rig) or "/app/" (gora-server). */
export function normalizeBase(base: string): string {
  const withSlash = base.endsWith("/") ? base : `${base}/`
  return withSlash.startsWith("/") ? withSlash : `/${withSlash}`
}

export function buildManifest(base: string): WebManifest {
  const root = normalizeBase(base)
  return {
    id: root,
    name: "Gora",
    short_name: "Gora",
    description: "Gora: ваши проекты, чаты и агенты в браузере",
    lang: "ru",
    dir: "ltr",
    start_url: root,
    scope: root,
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    orientation: "any",
    background_color: THEME_COLORS.dark,
    theme_color: THEME_COLORS.dark,
    categories: ["productivity", "developer"],
    prefer_related_applications: false,
    icons: [
      { src: `${root}icons/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${root}icons/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `${root}icons/icon-maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }
}

/** Files under src/web/pwa/icons that ship with the build, with the URL (relative to the base) each is served at. */
export const ICON_FILES = ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "favicon-32.png", "favicon-16.png", "login-logo.png"] as const
