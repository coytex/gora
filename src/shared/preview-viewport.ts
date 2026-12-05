/**
 * The preview's device viewport: presets, rotation, zoom and the CDP commands that apply them.
 * Pure (no electron), shared by the renderer (frame size, fit scale) and the main process (emulation).
 *
 * Scaling decision (docs/preview-host-d0.md): the frame is scaled with a CSS transform on a wrapper around the
 * <webview>; `setZoomFactor` and the `scale` field of Emulation.setDeviceMetricsOverride do nothing useful under
 * device emulation (measured), so they are not used.
 */

export type ViewportPresetId = "auto" | "phone" | "phone-small" | "tablet" | "laptop" | "custom"
export type PreviewColorScheme = "system" | "light" | "dark"
export type PreviewDpr = 1 | 2 | 3
/** "fit": the largest scale (at most 100%) at which the whole frame is visible. */
export type PreviewZoom = "fit" | number

export interface ViewportState {
  preset: ViewportPresetId
  /** Size of the custom viewport (CSS px). Presets carry their own size. */
  width: number
  height: number
  dpr: PreviewDpr
  /** A preset turned on its side. A custom size is rotated by swapping width and height instead. */
  landscape: boolean
  scheme: PreviewColorScheme
  zoom: PreviewZoom
}

interface DevicePreset {
  width: number
  height: number
  dpr: PreviewDpr
  mobile: boolean
  userAgent: string | null
}

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"
const IPAD_UA =
  "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"

export const VIEWPORT_PRESETS: Record<Exclude<ViewportPresetId, "auto" | "custom">, DevicePreset> = {
  phone: { width: 390, height: 844, dpr: 3, mobile: true, userAgent: IPHONE_UA },
  "phone-small": { width: 375, height: 667, dpr: 2, mobile: true, userAgent: IPHONE_UA },
  tablet: { width: 820, height: 1180, dpr: 2, mobile: true, userAgent: IPAD_UA },
  laptop: { width: 1280, height: 800, dpr: 1, mobile: false, userAgent: null },
}

export const VIEWPORT_MIN = 200
export const VIEWPORT_MAX = 4000
export const ZOOM_MIN = 0.25
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1] as const

export const DEFAULT_VIEWPORT: ViewportState = {
  preset: "auto",
  width: 1280,
  height: 800,
  dpr: 1,
  landscape: false,
  scheme: "system",
  zoom: "fit",
}

const PRESET_IDS: ViewportPresetId[] = ["auto", "phone", "phone-small", "tablet", "laptop", "custom"]

const clampSize = (value: unknown, fallback: number): number => {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback
  return Math.min(VIEWPORT_MAX, Math.max(VIEWPORT_MIN, n))
}

/** A viewport read from storage or an untrusted caller: every field is checked, the rest falls back to the default. */
export function normalizeViewport(raw: unknown): ViewportState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const preset = PRESET_IDS.includes(r.preset as ViewportPresetId) ? (r.preset as ViewportPresetId) : DEFAULT_VIEWPORT.preset
  const dpr = r.dpr === 1 || r.dpr === 2 || r.dpr === 3 ? r.dpr : DEFAULT_VIEWPORT.dpr
  const scheme = r.scheme === "light" || r.scheme === "dark" || r.scheme === "system" ? r.scheme : DEFAULT_VIEWPORT.scheme
  const zoom: PreviewZoom =
    r.zoom === "fit" || r.zoom === undefined
      ? "fit"
      : typeof r.zoom === "number" && Number.isFinite(r.zoom)
        ? Math.min(1, Math.max(ZOOM_MIN, r.zoom))
        : "fit"
  return {
    preset,
    width: clampSize(r.width, DEFAULT_VIEWPORT.width),
    height: clampSize(r.height, DEFAULT_VIEWPORT.height),
    dpr: preset === "custom" || preset === "auto" ? dpr : VIEWPORT_PRESETS[preset as keyof typeof VIEWPORT_PRESETS].dpr,
    landscape: r.landscape === true && preset !== "custom" && preset !== "auto",
    scheme,
    zoom,
  }
}

/** The device frame in CSS px, or null for "Авто" (the page fills the panel, no emulation). */
export function viewportSize(v: ViewportState): { width: number; height: number } | null {
  if (v.preset === "auto") return null
  if (v.preset === "custom") return { width: v.width, height: v.height }
  const p = VIEWPORT_PRESETS[v.preset]
  return v.landscape ? { width: p.height, height: p.width } : { width: p.width, height: p.height }
}

/** Choosing a preset resets what belongs to the previous one (rotation, DPR). A custom size starts from the current frame. */
export function withPreset(v: ViewportState, preset: ViewportPresetId): ViewportState {
  const size = viewportSize(v)
  if (preset === "custom") {
    return { ...v, preset, landscape: false, width: size?.width ?? v.width, height: size?.height ?? v.height }
  }
  return { ...v, preset, landscape: false, dpr: preset === "auto" ? v.dpr : VIEWPORT_PRESETS[preset].dpr }
}

export function withCustomSize(v: ViewportState, width: number, height: number): ViewportState {
  return { ...v, preset: "custom", landscape: false, width: clampSize(width, v.width), height: clampSize(height, v.height) }
}

export function rotated(v: ViewportState): ViewportState {
  if (v.preset === "auto") return v
  if (v.preset === "custom") return { ...v, width: v.height, height: v.width }
  return { ...v, landscape: !v.landscape }
}

/** The scale the frame is drawn at inside `avail`: "fit" shrinks it to fit (never above 100%), a number is used as is. */
export function effectiveScale(v: ViewportState, avail: { width: number; height: number }): number {
  const size = viewportSize(v)
  if (!size) return 1
  if (v.zoom !== "fit") return Math.min(1, Math.max(ZOOM_MIN, v.zoom))
  if (avail.width <= 0 || avail.height <= 0) return 1
  return Math.max(0.1, Math.min(1, avail.width / size.width, avail.height / size.height))
}

export interface DeviceMetrics {
  width: number
  height: number
  dpr: PreviewDpr
  mobile: boolean
  touch: boolean
  userAgent: string | null
}

/** What the emulation needs; null when the page is not emulated ("Авто"). */
export function deviceMetrics(v: ViewportState): DeviceMetrics | null {
  const size = viewportSize(v)
  if (!size || v.preset === "auto") return null
  if (v.preset === "custom") return { ...size, dpr: v.dpr, mobile: false, touch: false, userAgent: null }
  const p = VIEWPORT_PRESETS[v.preset]
  return { ...size, dpr: p.dpr, mobile: p.mobile, touch: p.mobile, userAgent: p.userAgent }
}

export interface CdpCommand {
  method: string
  params: Record<string, unknown>
}

/** The CDP commands that put a webview into `v`, in order. Idempotent: the host re-sends them after a reload or re-attach. */
export function viewportCommands(v: ViewportState): CdpCommand[] {
  const m = deviceMetrics(v)
  const commands: CdpCommand[] = []
  if (m) {
    commands.push(
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: { width: m.width, height: m.height, deviceScaleFactor: m.dpr, mobile: m.mobile, screenWidth: m.width, screenHeight: m.height },
      },
      { method: "Emulation.setTouchEmulationEnabled", params: { enabled: m.touch, maxTouchPoints: m.touch ? 5 : 1 } },
      { method: "Emulation.setUserAgentOverride", params: { userAgent: m.userAgent ?? "" } },
    )
  } else {
    commands.push(
      { method: "Emulation.clearDeviceMetricsOverride", params: {} },
      { method: "Emulation.setTouchEmulationEnabled", params: { enabled: false } },
      { method: "Emulation.setUserAgentOverride", params: { userAgent: "" } },
    )
  }
  commands.push({
    method: "Emulation.setEmulatedMedia",
    params: { features: [{ name: "prefers-color-scheme", value: v.scheme === "system" ? "" : v.scheme }] },
  })
  return commands
}
