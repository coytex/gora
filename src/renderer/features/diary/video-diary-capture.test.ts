import { afterEach, describe, expect, it, vi } from "vitest"
import { VideoDiaryCapture, supportedRecordingMime, recordingError } from "./video-diary-capture"
import { VIDEO_DIARY_MAX_BYTES } from "../../../shared/video-diary"
class Recorder {
  state = "inactive"; mimeType = "video/webm"; ondataavailable: ((event: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null; onerror: (() => void) | null = null
  start() { this.state = "recording" }
  stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["final"], { type: this.mimeType }) }); this.onstop?.() }
}
function fixture(get?: () => Promise<MediaStream>) {
  const track = { stop: vi.fn(), readyState: "live", onended: null }
  const stream = { getTracks: () => [track], getVideoTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
  const recorder = new Recorder()
  const capture = new VideoDiaryCapture({ getUserMedia: get ?? (async () => stream), createRecorder: () => recorder as unknown as MediaRecorder, mimeType: "video/webm" })
  return { track, stream, recorder, capture }
}
afterEach(() => vi.useRealTimers())
describe("video diary recorder lifecycle", () => {
  it("requests no devices until preview is explicitly opened, and preview never records", async () => {
    const get = vi.fn(async () => ({ getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] }) as unknown as MediaStream)
    const { capture } = fixture(get)
    expect(get).not.toHaveBeenCalled()
    await capture.openPreview()
    expect(capture.getSnapshot().phase).toBe("preview")
    expect(capture.getSnapshot().blob).toBeNull()
    capture.dispose()
  })
  it("stops tracks when a delayed permission request resolves after closing", async () => {
    let resolve!: (value: MediaStream) => void
    const { capture, stream, track } = fixture(() => new Promise(value => { resolve = value }))
    const request = capture.openPreview(); capture.dispose(); resolve(stream); await request
    expect(track.stop).toHaveBeenCalledOnce()
    expect(capture.getSnapshot().phase).not.toBe("preview")
  })
  it("waits for final recorder data, creates playback data and releases camera/mic", async () => {
    const { capture, recorder, track } = fixture()
    await capture.openPreview(); capture.start()
    recorder.ondataavailable?.({ data: new Blob(["first"], { type: "video/webm" }) })
    capture.stop()
    expect(capture.getSnapshot().phase).toBe("recorded")
    expect(await capture.getSnapshot().blob!.text()).toBe("firstfinal")
    expect(track.stop).toHaveBeenCalledOnce()
    capture.dispose()
  })
  it("discards recording on cancel and does not publish late callbacks", async () => {
    const { capture, recorder, track } = fixture()
    await capture.openPreview(); capture.start()
    const lateData = recorder.ondataavailable, lateStop = recorder.onstop
    capture.cancel(); lateData?.({ data: new Blob(["late"]) }); lateStop?.()
    expect(capture.getSnapshot().phase).toBe("idle")
    expect(capture.getSnapshot().blob).toBeNull()
    expect(track.stop).toHaveBeenCalledOnce()
    capture.dispose()
  })
  it("stops at the time limit, and rejects an oversized chunk instead of uploading it", async () => {
    vi.useFakeTimers()
    const first = fixture(); await first.capture.openPreview(); first.capture.start()
    vi.advanceTimersByTime(300_250)
    expect(first.capture.getSnapshot().phase).toBe("recorded")
    expect(first.capture.getSnapshot().notice).toContain("5 минут")
    first.capture.dispose()
    const second = fixture(); await second.capture.openPreview(); second.capture.start()
    second.recorder.ondataavailable?.({ data: { size: VIDEO_DIARY_MAX_BYTES + 1 } as Blob })
    expect(second.capture.getSnapshot().phase).toBe("error")
    expect(second.capture.getSnapshot().blob).toBeNull()
    expect(second.track.stop).toHaveBeenCalledOnce()
    second.capture.dispose()
  })
  it("reports denied permissions and unavailable formats truthfully", async () => {
    const { capture } = fixture(async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }) })
    await capture.openPreview()
    expect(capture.getSnapshot().error).toContain("Разрешите")
    expect(supportedRecordingMime(undefined)).toBeNull()
    expect(supportedRecordingMime({ isTypeSupported: () => false })).toBeNull()
    expect(recordingError({ name: "NotFoundError" })).toContain("не найдены")
    capture.dispose()
  })
})
