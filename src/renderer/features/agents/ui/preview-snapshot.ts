/**
 * While a menu is open over the preview, the page's <webview> steps aside (it is a native layer that would paint over the
 * menu), which left a blank white field. The last picture of the page is kept here and shown in its place until the menu
 * closes. The picture is taken after every load, and just before a toolbar menu opens.
 */
export class SnapshotKeeper {
  private last: string | null = null
  private capturing = false
  private lastAt = 0

  constructor(
    private readonly capture: () => Promise<string | null>,
    private readonly onChange: (frame: string | null) => void,
    private readonly now: () => number = Date.now,
  ) {}

  get frame(): string | null {
    return this.last
  }

  /** Take a new picture unless one is being taken or the last is younger than `minGapMs`. */
  async refresh(minGapMs = 0): Promise<void> {
    if (this.capturing || this.now() - this.lastAt < minGapMs) return
    this.capturing = true
    try {
      const frame = await this.capture()
      if (frame) {
        this.last = frame
        this.lastAt = this.now()
        this.onChange(frame)
      }
    } catch {
      // No picture: the field stays as it was
    } finally {
      this.capturing = false
    }
  }

  /** The page is another one now. */
  forget(): void {
    this.last = null
    this.lastAt = 0
    this.onChange(null)
  }
}

/** A base64 PNG from the preview host as an image source. */
export const pngDataUrl = (png: string): string => `data:image/png;base64,${png}`

/** The element that carries `data-occluded` while a menu or dialog is open over the dock (see useOverlayOcclusion). */
export const OCCLUSION_HOST_SELECTOR = "[data-dock-overlay-host]"
