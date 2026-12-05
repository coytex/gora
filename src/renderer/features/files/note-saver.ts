/**
 * Debounced, conflict-safe autosave of one note (no Save button). Every save
 * carries the revision it was based on; the server refuses a stale one, and
 * the saver stops and reports the conflict until the owner chooses.
 */
import { trpcErrorCode } from "./files-format"

export type SaveResult = { revision: string }
export type SaverStatus = "saved" | "dirty" | "saving" | "conflict" | "error"

export class NoteSaver {
  private timer: ReturnType<typeof setTimeout> | null = null
  private pending: string | null = null
  private inFlight: Promise<void> | null = null
  status: SaverStatus = "saved"

  constructor(
    private revision: string,
    private readonly save: (text: string, baseRevision: string) => Promise<SaveResult>,
    private readonly onStatus: (status: SaverStatus, detail?: { error?: unknown }) => void,
    private readonly delayMs = 800,
  ) {}

  get baseRevision() { return this.revision }

  private set(status: SaverStatus, detail?: { error?: unknown }) { this.status = status; this.onStatus(status, detail) }

  /** The text changed: save it after a quiet period. */
  change(text: string) {
    if (this.status === "conflict") { this.pending = text; return }
    this.pending = text
    this.set("dirty")
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; void this.flush() }, this.delayMs)
  }

  /** Save now (close, blur, ⌘S). Resolves when nothing is pending. */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (this.inFlight) await this.inFlight
    if (this.pending === null || this.status === "conflict") return
    const text = this.pending
    this.pending = null
    this.set("saving")
    this.inFlight = this.save(text, this.revision).then(
      (result) => { this.revision = result.revision; this.set(this.pending === null ? "saved" : "dirty") },
      (error: unknown) => {
        if (this.pending === null) this.pending = text
        const code = trpcErrorCode(error)
        this.set(code === "CONFLICT" ? "conflict" : "error", { error })
      },
    ).finally(() => { this.inFlight = null })
    await this.inFlight
    if (this.pending !== null && this.status === "dirty") await this.flush()
  }

  /** «Оставить мою»: write my text over their revision. */
  async keepMine(text: string, theirRevision: string) {
    this.revision = theirRevision
    this.pending = text
    this.set("dirty")
    await this.flush()
  }

  /** «Взять их»: drop my pending text and continue from their version. */
  takeTheirs(theirRevision: string) {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    this.pending = null
    this.revision = theirRevision
    this.set("saved")
  }

  dispose() { if (this.timer) clearTimeout(this.timer) }
}
