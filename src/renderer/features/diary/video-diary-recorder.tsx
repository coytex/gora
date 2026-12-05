import { useEffect, useRef, useState } from "react"
import { FileVideo, Play, Save, Square } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Input } from "../../components/ui/input"
import { Label } from "../../components/ui/label"
import { useIntlLocale, useT } from "../../lib/i18n"
import { trpc, trpcClient } from "../../lib/trpc"
import { Modal } from "./space-management"
import { VideoDiaryCapture, supportedRecordingMime, videoBlobBase64, type CaptureSnapshot } from "./video-diary-capture"
import "./video-diary-recorder.css"

export type VideoDiaryRecorderProps = { spaceId: string; onSaved: (entryId: string) => void; onClose: () => void }
const timeLabel = (seconds: number) => `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`

/** Opening this dialog does not request devices. Both preview and recording require a click. */
export function VideoDiaryRecorder(props: VideoDiaryRecorderProps) {
  return <RecorderPanel key={props.spaceId} {...props} />
}
function RecorderPanel({ spaceId, onSaved, onClose }: VideoDiaryRecorderProps) {
  const t = useT()
  const locale = useIntlLocale()
  const utils = trpc.useUtils()
  const capture = useRef<VideoDiaryCapture | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [draftScope, setDraftScope] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useState<CaptureSnapshot | null>(null)
  const [title, setTitle] = useState(() => t("notesEditor.videoRecorder.defaultTitle", { date: new Date().toLocaleDateString(locale) }))
  const [playback, setPlayback] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const locked = useRef(false)
  const savedInput = useRef<Parameters<typeof trpcClient.videoDiary.save.mutate>[0] | null>(null)
  const [frozen, setFrozen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discard, setDiscard] = useState<"close" | "restart" | null>(null)
  const mimeType = supportedRecordingMime(typeof MediaRecorder === "undefined" ? undefined : MediaRecorder)
  const available = !!mimeType && typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia
  const phase = snapshot?.phase ?? "idle"
  const active = phase === "recording" || phase === "stopping"
  const hasRecording = active || !!snapshot?.blob

  useEffect(() => {
    let mounted = true
    void trpcClient.diary.draftScope.query().then(scope => { if (mounted) setDraftScope(scope) }).catch(() => { if (mounted) setError(t("notesEditor.videoRecorder.profileError")) })
    return () => { mounted = false }
  }, [])
  useEffect(() => {
    if (!available || !mimeType) return
    const instance = new VideoDiaryCapture({ mimeType,
      getUserMedia: () => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } }, audio: { echoCancellation: true } }),
      createRecorder: (stream, type) => new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 1_000_000, audioBitsPerSecond: 96_000 }),
    })
    capture.current = instance
    setSnapshot(instance.getSnapshot())
    const unsubscribe = instance.subscribe(() => setSnapshot(instance.getSnapshot()))
    return () => { unsubscribe(); instance.dispose(); if (capture.current === instance) capture.current = null }
  }, [available, mimeType])
  useEffect(() => {
    if (!video.current) return
    video.current.srcObject = snapshot?.stream ?? null
    if (snapshot?.stream) void video.current.play().catch(() => {})
  }, [snapshot?.stream])
  useEffect(() => {
    if (!snapshot?.blob) { setPlayback(null); return }
    const url = URL.createObjectURL(snapshot.blob)
    setPlayback(url)
    return () => URL.revokeObjectURL(url)
  }, [snapshot?.blob])

  const reset = () => { capture.current?.cancel(); savedInput.current = null; setFrozen(false); setError(null); setDiscard(null) }
  const requestClose = () => {
    if (locked.current) return
    if (hasRecording) setDiscard("close")
    else { capture.current?.cancel(); onClose() }
  }
  const save = async () => {
    if (locked.current || !snapshot?.blob || !title.trim() || !draftScope) return
    locked.current = true; setPending(true); setFrozen(true); setError(null)
    try {
      // A failed/uncertain IPC call is retried with the exact same payload and operation ID.
      if (!savedInput.current) savedInput.current = { operationId: crypto.randomUUID(), draftScope, spaceId, title: title.trim(),
        base64: await videoBlobBase64(snapshot.blob), mimeType: snapshot.blob.type, durationSeconds: snapshot.durationSeconds }
      const result = await trpcClient.videoDiary.save.mutate(savedInput.current)
      void utils.diary.invalidate(); void utils.spaceLibrary.invalidate()
      onSaved(result.entryId)
      onClose()
    } catch (cause) {
      setError(cause instanceof Error && cause.message.includes("PROFILE_CHANGED") ? t("notesEditor.videoRecorder.profileChanged") : cause instanceof Error ? cause.message : t("notesEditor.videoRecorder.saveFailed"))
      if (!savedInput.current) setFrozen(false)
    } finally { locked.current = false; setPending(false) }
  }
  return <Modal title={t("notesEditor.videoRecorder.title")} close={requestClose} pending={pending}>
    <div className="gora-video-diary">
      <div className="gora-video-preview">
        <video ref={video} aria-hidden={!snapshot?.stream && !snapshot?.blob} className={snapshot?.stream ? "is-camera-preview" : ""} src={playback ?? undefined} autoPlay={!snapshot?.blob} muted={!snapshot?.blob} controls={!!snapshot?.blob} playsInline aria-label={snapshot?.blob ? t("notesEditor.videoRecorder.playbackLabel") : t("notesEditor.videoRecorder.previewLabel")} />
        {!snapshot?.stream && !snapshot?.blob && <div className="gora-video-placeholder"><FileVideo className="size-8" /><span>{phase === "requesting" ? t("notesEditor.videoRecorder.requesting") : t("notesEditor.videoRecorder.enableToPreview")}</span></div>}
        {active && <div className="gora-video-recording" role="status"><span aria-hidden="true" />{phase === "stopping" ? t("notesEditor.videoRecorder.stopping") : timeLabel(snapshot?.durationSeconds ?? 0)}</div>}
      </div>
      <p className="text-meta leading-5 text-muted-foreground">{t("notesEditor.videoRecorder.hint")}</p>
      {!available && <p role="alert" className="text-meta text-destructive">{t("notesEditor.videoRecorder.unavailable")}</p>}
      {(snapshot?.error || error) && <p role="alert" className="text-meta leading-5 text-destructive">{error || snapshot?.error}</p>}
      {snapshot?.notice && <p role="status" className="text-meta text-muted-foreground">{snapshot.notice}</p>}
      {snapshot?.blob && <div className="space-y-2"><Label htmlFor="video-diary-title">{t("notesEditor.videoRecorder.nameLabel")}</Label><Input id="video-diary-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={1000} disabled={pending || frozen} /><p className="text-meta text-muted-foreground">{t(error && frozen ? "notesEditor.videoRecorder.sizeLineRetry" : "notesEditor.videoRecorder.sizeLine", { time: timeLabel(snapshot.durationSeconds), size: (snapshot.blob.size / 1024 / 1024).toFixed(1) })}</p></div>}
      {discard ? <div className="gora-video-discard"><p className="text-body">{discard === "close" ? t("notesEditor.videoRecorder.discardClose") : t("notesEditor.videoRecorder.discardRestart")}</p><div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" disabled={pending} onClick={() => setDiscard(null)}>{t("notesEditor.videoRecorder.goBack")}</Button><Button variant="destructive" disabled={pending} onClick={() => { const next = discard; reset(); if (next === "close") onClose(); else void capture.current?.openPreview() }}>{t("notesEditor.videoRecorder.discard")}</Button></div></div>
        : <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={pending} onClick={requestClose}>{t("common.cancel")}</Button>
          {(phase === "idle" || phase === "error") && <Button disabled={!available || !draftScope || pending} onClick={() => { setError(null); void capture.current?.openPreview() }}>{t("notesEditor.videoRecorder.enable")}</Button>}
          {phase === "preview" && <Button onClick={() => capture.current?.start()}><Play className="mr-2 size-4" />{t("notesEditor.videoRecorder.start")}</Button>}
          {active && <Button variant="outline" disabled={phase === "stopping"} onClick={() => capture.current?.stop()}><Square className="mr-2 size-4" />{t("notesEditor.videoRecorder.stop")}</Button>}
          {snapshot?.blob && <><Button variant="outline" disabled={pending} onClick={() => setDiscard("restart")}>{t("notesEditor.videoRecorder.rerecord")}</Button><Button disabled={pending || !title.trim()} onClick={() => void save()}><Save className="mr-2 size-4" />{pending ? t("notesEditor.videoRecorder.saving") : error && frozen ? t("notesEditor.videoRecorder.retrySave") : t("notesEditor.videoRecorder.save")}</Button></>}
        </div>}
    </div>
  </Modal>
}
