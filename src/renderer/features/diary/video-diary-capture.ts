import { VIDEO_DIARY_MAX_BYTES, VIDEO_DIARY_MAX_SECONDS, VIDEO_DIARY_MIME_TYPES } from "../../../shared/video-diary"
import { translate } from "../../lib/i18n"

export function supportedRecordingMime(recorder: Pick<typeof MediaRecorder, "isTypeSupported"> | undefined): string | null {
  if (!recorder || typeof recorder.isTypeSupported !== "function") return null
  return VIDEO_DIARY_MIME_TYPES.find(type => recorder.isTypeSupported(type)) ?? null
}
export function recordingError(error: unknown): string {
  const name = error && typeof error === "object" && "name" in error ? error.name : ""
  if (name === "NotAllowedError" || name === "SecurityError") return translate("notesEditor.videoCapture.denied")
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return translate("notesEditor.videoCapture.notFound")
  if (name === "NotReadableError" || name === "TrackStartError") return translate("notesEditor.videoCapture.notReadable")
  return error instanceof Error ? error.message : translate("notesEditor.videoCapture.recordFailed")
}
export type CaptureSnapshot = {
  phase: "idle" | "requesting" | "preview" | "recording" | "stopping" | "recorded" | "error";
  stream: MediaStream | null; blob: Blob | null; durationSeconds: number; error: string | null; notice: string | null;
}
type Platform = { getUserMedia: () => Promise<MediaStream>; createRecorder: (stream: MediaStream, mimeType: string) => MediaRecorder; mimeType: string }
const initial = (): CaptureSnapshot => ({ phase: "idle", stream: null, blob: null, durationSeconds: 0, error: null, notice: null })

/** No device is requested by construction. Late events cannot revive a cancelled capture. */
export class VideoDiaryCapture {
  private snapshot = initial()
  private listeners = new Set<() => void>()
  private generation = 0
  private disposed = false
  private recorder: MediaRecorder | null = null
  private stream: MediaStream | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private startedAt = 0
  private chunks: Blob[] = []
  private bytes = 0
  constructor(private platform: Platform) {}
  getSnapshot = () => this.snapshot
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private update(patch: Partial<CaptureSnapshot>) {
    if (this.disposed) return
    this.snapshot = { ...this.snapshot, ...patch }
    this.listeners.forEach(listener => listener())
  }
  private clearTimer() { if (this.timer) clearInterval(this.timer); this.timer = null }
  private release() {
    this.clearTimer()
    const recorder = this.recorder; this.recorder = null
    if (recorder) {
      recorder.ondataavailable = null; recorder.onstop = null; recorder.onerror = null
      if (recorder.state !== "inactive") { try { recorder.stop() } catch { /* Tracks below still stop. */ } }
    }
    const stream = this.stream; this.stream = null
    stream?.getTracks().forEach(track => { track.onended = null; track.stop() })
    this.chunks = []; this.bytes = 0
  }
  async openPreview() {
    if (this.disposed || this.snapshot.phase === "requesting") return
    const token = ++this.generation
    this.release(); this.update({ ...initial(), phase: "requesting" })
    try {
      const stream = await this.platform.getUserMedia()
      if (this.disposed || token !== this.generation) { stream.getTracks().forEach(track => track.stop()); return }
      this.stream = stream
      stream.getTracks().forEach(track => { track.onended = () => {
        if (token !== this.generation) return
        if (this.snapshot.phase === "recording") { this.update({ notice: translate("notesEditor.videoCapture.disconnectedRecording") }); this.stop() }
        else if (this.snapshot.phase === "preview") this.fail(translate("notesEditor.videoCapture.disconnectedPreview"))
      } })
      this.update({ phase: "preview", stream })
    } catch (error) { if (token === this.generation) this.fail(recordingError(error)) }
  }
  start() {
    if (this.disposed || this.snapshot.phase !== "preview" || !this.stream) return
    if (this.stream.getTracks().some(track => track.readyState !== "live")) { this.fail(translate("notesEditor.videoCapture.disconnected")); return }
    const token = this.generation
    try {
      const recorder = this.recorder = this.platform.createRecorder(this.stream, this.platform.mimeType)
      this.chunks = []; this.bytes = 0; this.startedAt = Date.now()
      recorder.ondataavailable = event => {
        if (this.disposed || token !== this.generation || !event.data.size) return
        if (this.bytes + event.data.size > VIDEO_DIARY_MAX_BYTES) { this.fail(translate("notesEditor.videoCapture.tooLarge")); return }
        this.chunks.push(event.data); this.bytes += event.data.size
        if (this.bytes >= VIDEO_DIARY_MAX_BYTES - 2 * 1024 * 1024 && this.snapshot.phase === "recording") {
          this.update({ notice: translate("notesEditor.videoCapture.sizeLimit") }); this.stop()
        }
      }
      recorder.onerror = () => { if (token === this.generation) this.fail(translate("notesEditor.videoCapture.recorderError")) }
      recorder.onstop = () => {
        if (this.disposed || token !== this.generation) return
        const blob = new Blob(this.chunks, { type: recorder.mimeType || this.platform.mimeType })
        const durationSeconds = Math.min(VIDEO_DIARY_MAX_SECONDS + 5, (Date.now() - this.startedAt) / 1000)
        this.release()
        if (!blob.size) this.fail(translate("notesEditor.videoCapture.noData"))
        else this.update({ phase: "recorded", stream: null, blob, durationSeconds })
      }
      this.update({ phase: "recording", durationSeconds: 0, error: null, notice: null })
      recorder.start(1000)
      this.timer = setInterval(() => {
        const durationSeconds = (Date.now() - this.startedAt) / 1000
        this.update({ durationSeconds })
        if (durationSeconds >= VIDEO_DIARY_MAX_SECONDS) { this.update({ notice: translate("notesEditor.videoCapture.timeLimit") }); this.stop() }
      }, 250)
    } catch (error) { this.fail(recordingError(error)) }
  }
  stop() {
    if (this.snapshot.phase !== "recording" || !this.recorder) return
    this.clearTimer(); this.update({ phase: "stopping" })
    try { this.recorder.stop() } catch (error) { this.fail(recordingError(error)) }
  }
  private fail(error: string) { ++this.generation; this.release(); this.update({ phase: "error", stream: null, blob: null, error }) }
  cancel() { ++this.generation; this.release(); this.update(initial()) }
  dispose() { ++this.generation; this.release(); this.disposed = true; this.listeners.clear() }
}

export function videoBlobBase64(blob: Blob): Promise<string> {
  if (!blob.size || blob.size > VIDEO_DIARY_MAX_BYTES) return Promise.reject(new Error(translate("notesEditor.videoCapture.sizeRule")))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(translate("notesEditor.videoCapture.prepareFailed")))
    reader.onload = () => {
      const value = String(reader.result ?? ""), comma = value.indexOf(",")
      if (comma < 0) reject(new Error(translate("notesEditor.videoCapture.readFailed"))); else resolve(value.slice(comma + 1))
    }
    reader.readAsDataURL(blob)
  })
}
