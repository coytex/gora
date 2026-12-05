/**
 * Electron half of «Результаты» pictures (the rules and the diff are in src/main/lib/preview-host/snapper.ts):
 * one hidden, off-screen window per picture with its own throwaway session. It can reach loopback addresses only,
 * opens no windows, follows no link out, and is destroyed when the picture is taken.
 */
import { BrowserWindow, powerMonitor } from "electron"
import { randomUUID } from "node:crypto"
import { SHOT_MAX_HEIGHT, SHOT_MIN_HEIGHT } from "../../shared/preview-results"
import { getCaptureGovernor } from "../lib/preview-host/capture-governor"
import { installSnapper, isLoopbackHttp, type SnapImage } from "../lib/preview-host/snapper"

const LOAD_TIMEOUT_MS = 25_000
const SETTLE_MS = 700

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** The hidden pages alive right now: a quit or the owner's input destroys them at once. */
const live = new Set<BrowserWindow>()

function destroyLive(): void {
  for (const win of [...live]) {
    live.delete(win)
    if (!win.isDestroyed()) win.destroy()
  }
}

async function snapOne(url: string, width: number): Promise<SnapImage> {
  const win = new BrowserWindow({
    show: false,
    width,
    height: 900,
    useContentSize: true,
    frame: false,
    skipTaskbar: true,
    webPreferences: {
      offscreen: true,
      partition: `snap-${randomUUID()}`,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
    },
  })
  live.add(win)
  try {
    const contents = win.webContents
    contents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isLoopbackHttp(details.url) && !details.url.startsWith("data:") }))
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("will-navigate", (event, target) => {
      if (!isLoopbackHttp(target)) event.preventDefault()
    })
    // The page only has to hold still for one picture: a low rate keeps the offscreen compositor from competing with the UI
    contents.setFrameRate(2)
    await Promise.race([contents.loadURL(url), sleep(LOAD_TIMEOUT_MS).then(() => Promise.reject(new Error("load timeout")))])
    await sleep(SETTLE_MS)
    const measured = Number(await contents.executeJavaScript("Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)", false).catch(() => 0))
    const height = Math.min(SHOT_MAX_HEIGHT, Math.max(SHOT_MIN_HEIGHT, Number.isFinite(measured) ? Math.ceil(measured) : SHOT_MIN_HEIGHT))
    win.setContentSize(width, height)
    await sleep(500)
    const image = await contents.capturePage()
    // A high-density screen gives twice the pixels: pictures are always at the page's own width
    const scaled = image.getSize().width > width ? image.resize({ width, quality: "good" }) : image
    const size = scaled.getSize()
    if (size.width === 0 || size.height === 0) throw new Error("empty picture")
    return { png: scaled.toPNG(), bitmap: { width: size.width, height: size.height, data: scaled.toBitmap() }, title: contents.getTitle().slice(0, 200) }
  } finally {
    live.delete(win)
    if (!win.isDestroyed()) win.destroy()
  }
}

export function installPreviewSnapper(): void {
  getCaptureGovernor().configure({ idleSeconds: () => powerMonitor.getSystemIdleTime(), onAbort: destroyLive })
  installSnapper(snapOne)
}
