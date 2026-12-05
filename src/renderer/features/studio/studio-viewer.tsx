import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, Copy, Download, FileText, FileVideo, Image, ImageOff, Microphone, RotateCcw, Star, Trash2 } from "../../icons/gora"
import { StudioSpeechIcon } from "../../icons/gora/studio-audio"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog"
import { toast } from "sonner"
import { formatDate, useIntlLocale, useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { type StudioGeneration } from "../../../shared/studio"
import { formatUsd, paramsLine, providerName, sourceLine, studioAssetUrl, type StudioTile } from "./studio-model"
import { StudioAudioPlayer } from "./studio-audio-player"
import { audioKindOf, audioParamsLine, hasTranscript, mediaFace, transcriptCopyText, transcriptParamsLine } from "./studio-playback-model"
import { StudioTranscriptView } from "./studio-transcript-view"
import "./studio-playback.css"

export interface StudioViewerProps {
  /** The finished result on show (a picture, a video, a sound, a file or a transcript); null closes the dialog. */
  tile: StudioTile | null
  onClose: () => void
  /** The neighbours in the gallery (arrow keys and the side buttons); undefined at the ends. */
  onPrev?: () => void
  onNext?: () => void
  onDownload: (tile: StudioTile) => void
  onCopyPrompt: (generation: StudioGeneration) => void
  /** «Использовать снова»: fills the form with this generation's request (the owner then changes it or runs it). */
  onRepeat: (generation: StudioGeneration) => void
  /** Offered on pictures when a photo model can start from one. */
  onUseAsSource?: (tile: StudioTile) => void
  /** Offered on pictures when a video model can start from one. */
  onMakeVideo?: (tile: StudioTile) => void
  /** Offered on speech: opens the transcribe form with this sound as its input. */
  onTranscribe?: (tile: StudioTile) => void
  /** Offered on a transcript: opens the speech form with its text. */
  onSpeak?: (generation: StudioGeneration) => void
  onToggleFavorite: (generation: StudioGeneration) => void
  onRemove: (generation: StudioGeneration) => void
  downloading?: boolean
}

function Action({ icon, label, onClick, danger, disabled, name }: { icon: ReactNode; label: string; onClick: () => void; danger?: boolean; disabled?: boolean; name: string }) {
  return (
    <button type="button" className={cn("studio-viewer-action", danger && "is-danger")} onClick={onClick} disabled={disabled} data-studio-action={name}>
      {icon}
      <span>{label}</span>
    </button>
  )
}

/** Keys that belong to the control in focus: the player seeks, the search types. */
const KEEPS_ARROWS = new Set(["VIDEO", "AUDIO", "INPUT", "TEXTAREA"])

/** One result, large: the picture, the player or the transcript, what it was made from, and what can be done with it. */
export function StudioViewer(props: StudioViewerProps) {
  const { tile, onClose, onPrev, onNext } = props
  const t = useT()
  const locale = useIntlLocale()
  const [broken, setBroken] = useState(false)
  const [sourceGone, setSourceGone] = useState(false)
  const [time, setTime] = useState(0)
  const audioRef = useRef<HTMLAudioElement>(null)
  useEffect(() => { setBroken(false); setSourceGone(false); setTime(0) }, [tile?.key])
  const seek = useCallback((seconds: number) => {
    const element = audioRef.current
    if (!element) return
    element.currentTime = seconds
    void Promise.resolve(element.play()).catch(() => {})
  }, [])

  const generation = tile?.generation ?? null
  const output = tile?.output ?? null
  const transcript = generation && hasTranscript(generation) ? generation.transcript : null
  // The recording a transcript was made from: still there while a transcript keeps it (the player says so when the file is gone).
  const sourceAssetId = transcript && !sourceGone ? generation?.params?.inputAudioAssetId ?? generation?.inputAssetIds?.[0] ?? null : null
  const face = useMemo(() => (tile && generation ? (transcript ? "transcript" as const : mediaFace(generation, output)) : null), [tile, generation, output, transcript])
  if (!tile || !generation || !face || (!output && !transcript)) return null

  const url = output ? studioAssetUrl(output.assetId) : ""
  const params = face === "audio" ? audioParamsLine(generation, output, t) : face === "transcript" ? transcriptParamsLine(generation, t, locale) : paramsLine(generation, t)
  const source = sourceLine(generation, t)
  const size = output?.width && output.height ? `${output.width}×${output.height}` : null
  const cost = generation.costUsd !== null && generation.costUsd !== undefined
    ? generation.costUsd === 0 ? t("studio.price.free") : `${generation.costEstimated ? "≈ " : ""}${formatUsd(generation.costUsd)}`
    : null
  const speech = face === "audio" && audioKindOf(generation) === "speech"
  const title = transcript ? generation.prompt || generation.modelLabel : generation.modelLabel

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        className="studio-viewer"
        aria-describedby={generation.prompt ? "studio-viewer-prompt" : undefined}
        onKeyDown={(event) => {
          // The player keeps its own arrows (seeking), the search its own (the caret).
          if (KEEPS_ARROWS.has((event.target as HTMLElement).tagName)) return
          if (event.key === "ArrowLeft" && onPrev) { event.preventDefault(); onPrev() }
          if (event.key === "ArrowRight" && onNext) { event.preventDefault(); onNext() }
        }}
      >
        <div className={cn("studio-viewer-media", `is-${face}`)} data-studio-face={face}>
          {broken ? (
            <div className="studio-tile-broken"><ImageOff className="size-5" /><span>{t("studio.gallery.fileMissing")}</span></div>
          ) : face === "transcript" && transcript ? (
            <>
              {sourceAssetId ? <StudioAudioPlayer key={tile.key} ref={audioRef} assetId={sourceAssetId} durationSec={transcript.durationSec ?? generation.params?.inputSeconds ?? null} label={t("studioPlayback.viewer.sourceAudio")} onTimeUpdate={setTime} onFailed={() => setSourceGone(true)} /> : null}
              <StudioTranscriptView transcript={transcript} currentTime={time} onSeek={sourceAssetId ? seek : undefined} createdAt={generation.createdAt} title={title} />
            </>
          ) : face === "audio" && output ? (
            <StudioAudioPlayer key={tile.key} assetId={output.assetId} durationSec={output.durationSec} label={generation.prompt.slice(0, 60)} />
          ) : face === "file" ? (
            <>
              <FileText />
              <p className="studio-viewer-hint">{t("studioPlayback.viewer.fileHint")}</p>
            </>
          ) : face === "video" ? (
            // Opens playing but silent: sound never starts by itself (the player's own control turns it on).
            <video key={tile.key} src={url} controls autoPlay muted playsInline loop={Boolean(output?.durationSec && output.durationSec <= 12)} onError={() => setBroken(true)} />
          ) : (
            <img key={tile.key} src={url} alt={generation.prompt} onError={() => setBroken(true)} />
          )}
          {onPrev && (
            <button type="button" className="studio-viewer-nav is-prev" onClick={onPrev} aria-label={t("studio.viewer.prev")} title={t("studio.viewer.prev")}><ChevronLeft className="size-4" /></button>
          )}
          {onNext && (
            <button type="button" className="studio-viewer-nav is-next" onClick={onNext} aria-label={t("studio.viewer.next")} title={t("studio.viewer.next")}><ChevronRight className="size-4" /></button>
          )}
        </div>

        <aside className="studio-viewer-side">
          <DialogTitle className="studio-viewer-title">{generation.modelLabel}</DialogTitle>
          <div className="studio-viewer-meta">
            {[providerName(generation.provider), formatDate(generation.createdAt, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })].join(" · ")}
          </div>

          {generation.prompt && <DialogDescription id="studio-viewer-prompt" className="studio-viewer-prompt">{generation.prompt}</DialogDescription>}

          <dl className="studio-viewer-facts">
            {params && (<><dt>{t("studio.viewer.params")}</dt><dd>{params}</dd></>)}
            {size && (<><dt>{t("studio.viewer.size")}</dt><dd>{size}</dd></>)}
            {source && (<><dt>{t("studio.viewer.source")}</dt><dd data-studio-source>{source}</dd></>)}
            {cost && (<><dt>{t("studio.viewer.cost")}</dt><dd title={generation.costEstimated ? t("studio.viewer.costEstimated") : undefined}>{cost}</dd></>)}
          </dl>
          {transcript && !sourceAssetId && <p className="studio-viewer-hint is-side" data-studio-no-source>{t("studioPlayback.viewer.noSource")}</p>}

          <div className="studio-viewer-actions">
            {/* A transcript has no file: its texts are saved from the view itself. */}
            {output && <Action name="download" icon={<Download className="size-4" />} label={t("studio.actions.download")} onClick={() => props.onDownload(tile)} disabled={props.downloading || broken} />}
            {transcript ? (
              <Action name="copy" icon={<Copy className="size-4" />} label={t("studio.actions.copyText")} onClick={() => {
                void navigator.clipboard.writeText(transcriptCopyText(transcript)).then(() => toast.success(t("studioPlayback.transcript.copied")), () => toast.error(t("studioPlayback.transcript.copyFailed")))
              }} />
            ) : (
              <Action name="copy" icon={<Copy className="size-4" />} label={t("studio.actions.copyPrompt")} onClick={() => props.onCopyPrompt(generation)} />
            )}
            {(!transcript || sourceAssetId) && (
              <Action name="repeat" icon={<RotateCcw className="size-4" />} label={t(transcript ? "studio.actions.transcribeAgain" : "studio.actions.useAgain")} onClick={() => props.onRepeat(generation)} />
            )}
            {speech && props.onTranscribe && (
              <Action name="transcribe" icon={<Microphone className="size-4" />} label={t("studioPlayback.viewer.transcribe")} onClick={() => props.onTranscribe!(tile)} disabled={broken} />
            )}
            {transcript && props.onSpeak && (
              <Action name="speak" icon={<StudioSpeechIcon className="size-4" />} label={t("studioPlayback.viewer.speak")} onClick={() => props.onSpeak!(generation)} />
            )}
            {face === "image" && props.onUseAsSource && (
              <Action name="source" icon={<Image className="size-4" />} label={t("studio.actions.useAsSource")} onClick={() => props.onUseAsSource!(tile)} disabled={broken} />
            )}
            {face === "image" && props.onMakeVideo && (
              <Action name="video" icon={<FileVideo className="size-4" />} label={t("studio.actions.makeVideo")} onClick={() => props.onMakeVideo!(tile)} />
            )}
            <Action
              name="favorite"
              icon={<Star className="size-4" fill={generation.favorite ? "currentColor" : "none"} />}
              label={t(generation.favorite ? "studio.actions.unfavorite" : "studio.actions.favorite")}
              onClick={() => props.onToggleFavorite(generation)}
            />
            <Action name="remove" danger icon={<Trash2 className="size-4" />} label={t("common.delete")} onClick={() => props.onRemove(generation)} />
          </div>
        </aside>
      </DialogContent>
    </Dialog>
  )
}
