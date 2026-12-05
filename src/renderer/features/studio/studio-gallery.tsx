import { useEffect, useMemo, useRef, useState } from "react"
import { AlertCircle, CirclePlay, FileText, FileVideo, Image, ImageOff, Star, Trash2 } from "../../icons/gora"
import { StudioAudioIcon, StudioTranscriptIcon } from "../../icons/gora/studio-audio"
import { useIntlLocale, useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { isStudioActive, type StudioGeneration, type StudioKind } from "../../../shared/studio"
import { dayLabel, elapsedSeconds, errorText, formatClock, formatUsd, groupByDay, sourceLine, studioAssetUrl, type StudioTile } from "./studio-model"
import { StudioErrorDetail } from "./studio-error-detail"
import { audioKindOf, hasTranscript, mediaFace, transcriptParamsLine } from "./studio-playback-model"
import { audioKindIcon, StudioPlayButton } from "./studio-audio-player"
import { transcriptExcerpt } from "../../../shared/studio-transcript-format"
import "./studio-playback.css"

export interface StudioGalleryProps {
  kind: StudioKind
  tiles: readonly StudioTile[]
  /** The first page has not arrived yet. */
  loading?: boolean
  favoritesOnly?: boolean
  hasMore?: boolean
  loadingMore?: boolean
  /** The last «load more» failed: the list offers a button, since scrolling alone would not ask again. */
  loadMoreFailed?: boolean
  /** The first page did not load: the reason, shown in place of the list with «Повторить» (never as an empty gallery). */
  loadError?: string | null
  onReload?: () => void
  /** Ids being sent again by «Повторить». */
  retrying?: ReadonlySet<string>
  onLoadMore?: () => void
  onOpen: (tile: StudioTile) => void
  onCancel: (generation: StudioGeneration) => void
  onRetry: (generation: StudioGeneration) => void
  onRemove: (generation: StudioGeneration) => void
  onToggleFavorite: (generation: StudioGeneration) => void
  /** Ids with a cancel in flight. */
  canceling?: ReadonlySet<string>
  /** For tests: a fixed clock. */
  now?: number
}

/** A clock that ticks once a second while something runs. */
function useNow(ticking: boolean, fixed?: number): number {
  const [now, setNow] = useState(() => fixed ?? Date.now())
  useEffect(() => {
    if (!ticking || fixed !== undefined) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking, fixed])
  return fixed ?? now
}

/** The right side: everything generated, newest first, under its day. Running, failed and canceled jobs are cards in place. */
export function StudioGallery(props: StudioGalleryProps) {
  const { kind, tiles, loading, favoritesOnly, hasMore, loadingMore, loadMoreFailed, onLoadMore } = props
  const t = useT()
  const intlLocale = useIntlLocale()
  const days = useMemo(() => groupByDay(tiles), [tiles])
  const anyActive = useMemo(() => tiles.some((tile) => isStudioActive(tile.generation.status)), [tiles])
  const now = useNow(anyActive, props.now)

  // The next page loads when the end of the list comes near the visible area.
  const sentinel = useRef<HTMLDivElement>(null)
  const loadMore = useRef(onLoadMore)
  loadMore.current = onLoadMore
  useEffect(() => {
    const node = sentinel.current
    if (!node || !hasMore || loadMoreFailed || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) loadMore.current?.() }, { rootMargin: "600px 0px" })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMore, loadMoreFailed, tiles.length])

  if (tiles.length === 0) {
    if (loading) return <div className="studio-gallery-empty"><p className="studio-empty-hint">{t("common.loading")}</p></div>
    if (props.loadError != null) {
      return (
        <div className="studio-gallery-empty" role="alert" data-studio-gallery-error>
          <p className="studio-empty-title">{t("studio.gallery.loadFailed")}</p>
          {props.loadError && <p className="studio-empty-hint">{props.loadError}</p>}
          {props.onReload && <button type="button" className="studio-secondary" onClick={props.onReload} data-studio-gallery-reload>{t("common.retry")}</button>}
        </div>
      )
    }
    return (
      <div className="studio-gallery-empty" data-studio-gallery-empty>
        {favoritesOnly ? <Star className="size-5" /> : kind === "video" ? <FileVideo className="size-5" /> : kind === "audio" ? <StudioAudioIcon className="size-5" /> : kind === "transcript" ? <StudioTranscriptIcon className="size-5" /> : <Image className="size-5" />}
        <p className="studio-empty-title">{t(favoritesOnly ? "studio.gallery.emptyFavorites" : kind === "video" ? "studio.gallery.emptyVideo" : kind === "audio" ? "studioPlayback.gallery.emptyAudio" : kind === "transcript" ? "studioPlayback.gallery.emptyTranscript" : "studio.gallery.emptyImage")}</p>
        {!favoritesOnly && <p className="studio-empty-hint">{t(kind === "transcript" ? "studioPlayback.gallery.emptyHintTranscript" : "studio.gallery.emptyHint")}</p>}
      </div>
    )
  }

  return (
    <div className="studio-gallery" data-studio-gallery={kind}>
      {days.map((day) => (
        <section key={day.dayStart} className="studio-day" data-studio-day={day.dayStart}>
          <h3 className="studio-day-title">{dayLabel(day.dayStart, now, t, intlLocale)}</h3>
          <div className={cn("studio-grid", kind === "video" && "is-video", kind === "audio" && "is-audio", kind === "transcript" && "is-transcript")}>
            {day.tiles.map((tile) => (
              tile.output
                ? <MediaTile key={tile.key} tile={tile} onOpen={props.onOpen} onToggleFavorite={props.onToggleFavorite} />
                : hasTranscript(tile.generation)
                  ? <TranscriptTile key={tile.key} tile={tile} onOpen={props.onOpen} onToggleFavorite={props.onToggleFavorite} />
                  : <JobCard key={tile.key} tile={tile} now={now} canceling={props.canceling?.has(tile.generation.id) ?? false} retrying={props.retrying?.has(tile.generation.id) ?? false} onCancel={props.onCancel} onRetry={props.onRetry} onRemove={props.onRemove} />
            ))}
          </div>
        </section>
      ))}
      {hasMore && (
        <div ref={sentinel} className="studio-gallery-more">
          {loadingMore ? t("common.loading") : loadMoreFailed ? (
            <button type="button" className="studio-secondary" onClick={() => onLoadMore?.()} data-studio-load-more>{t("studio.gallery.showMore")}</button>
          ) : null}
        </div>
      )}
    </div>
  )
}

function StarButton({ generation, onToggleFavorite }: { generation: StudioGeneration; onToggleFavorite: (generation: StudioGeneration) => void }) {
  const t = useT()
  // The star belongs to the generation: with several results it marks them all, and says so.
  const many = (generation.outputs?.length ?? 0) > 1
  const starLabel = t(generation.favorite ? (many ? "studio.actions.unfavoriteAll" : "studio.actions.unfavorite") : many ? "studio.actions.favoriteAll" : "studio.actions.favorite")
  return (
    <button
      type="button"
      className={cn("studio-tile-star", generation.favorite && "is-on")}
      aria-pressed={generation.favorite}
      aria-label={starLabel}
      title={starLabel}
      onClick={() => onToggleFavorite(generation)}
    >
      <Star className="size-3.5" fill={generation.favorite ? "currentColor" : "none"} />
    </button>
  )
}

/** A mime's short name for a tile that has no picture to show: «audio/flac» → «flac». */
const extensionOf = (mime: string | null | undefined): string => (mime?.split("/")[1] ?? "").split(/[;+]/)[0]!.slice(0, 8)

function MediaTile({ tile, onOpen, onToggleFavorite }: { tile: StudioTile; onOpen: (tile: StudioTile) => void; onToggleFavorite: (generation: StudioGeneration) => void }) {
  const t = useT()
  const { generation } = tile
  const output = tile.output!
  const [broken, setBroken] = useState(false)
  const [length, setLength] = useState<number | null>(output.durationSec ?? generation.params?.duration ?? null)
  const face = mediaFace(generation, output)
  const video = face === "video"
  const url = studioAssetUrl(output.assetId)
  const source = sourceLine(generation, t)
  const AudioIcon = audioKindIcon(audioKindOf(generation))
  const showLength = (video && !broken) || (face === "audio" && length)
  const openKey = face === "video" ? "studio.gallery.openVideo" : face === "audio" ? "studioPlayback.gallery.openAudio" : face === "file" ? "studioPlayback.gallery.openFile" : "studio.gallery.openImage"
  return (
    <div className="studio-tile" data-studio-tile={tile.key} data-status="done" data-studio-face={face}>
      <button type="button" className="studio-tile-open" onClick={() => onOpen(tile)} aria-label={t(openKey, { prompt: generation.prompt.slice(0, 80) })} title={generation.prompt}>
        {broken ? (
          <span className="studio-tile-broken"><ImageOff className="size-5" /><span>{t("studio.gallery.fileMissing")}</span></span>
        ) : face === "audio" ? (
          <span className="studio-face is-audio"><AudioIcon className="size-5" /><span className="studio-face-text">{generation.prompt}</span></span>
        ) : face === "file" ? (
          <span className="studio-face is-file"><FileText className="size-5" /><span className="studio-face-ext">{extensionOf(output.mime)}</span><span className="studio-face-text">{generation.prompt}</span></span>
        ) : video ? (
          // The poster is the first frame: metadata is enough, the file itself loads when the viewer opens.
          <video
            src={`${url}#t=0.1`}
            preload="metadata"
            muted
            playsInline
            tabIndex={-1}
            onLoadedMetadata={(event) => { const d = event.currentTarget.duration; if (Number.isFinite(d) && d > 0) setLength(d) }}
            onError={() => setBroken(true)}
          />
        ) : (
          <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} />
        )}
        {(showLength || source) && (
          <span className="studio-tile-foot">
            {showLength && (
              <span className="studio-tile-badge" data-studio-length>
                {video && <CirclePlay className="size-3.5" />}
                {length ? formatClock(Math.round(length)) : null}
              </span>
            )}
            {source && <span className="studio-tile-source" data-studio-source>{source}</span>}
          </span>
        )}
      </button>
      {face === "audio" && !broken && <StudioPlayButton assetId={output.assetId} />}
      <StarButton generation={generation} onToggleFavorite={onToggleFavorite} />
    </div>
  )
}

/** A finished transcript has no file to show: its tile is the first lines of the text, the length and the language. */
function TranscriptTile({ tile, onOpen, onToggleFavorite }: { tile: StudioTile; onOpen: (tile: StudioTile) => void; onToggleFavorite: (generation: StudioGeneration) => void }) {
  const t = useT()
  const locale = useIntlLocale()
  const { generation } = tile
  const transcript = generation.transcript!
  const source = sourceLine(generation, t)
  const facts = transcriptParamsLine(generation, t, locale)
  const excerpt = transcriptExcerpt(transcript, 400)
  return (
    <div className="studio-tile" data-studio-tile={tile.key} data-status="done" data-studio-face="transcript">
      <button type="button" className="studio-tile-open" onClick={() => onOpen(tile)} aria-label={t("studioPlayback.gallery.openTranscript", { prompt: (excerpt || generation.prompt).slice(0, 80) })} title={generation.prompt}>
        <span className="studio-face is-transcript">
          <StudioTranscriptIcon className="size-5" />
          <span className="studio-face-text">{excerpt || t("studioPlayback.gallery.noText")}</span>
        </span>
        {(facts || source) && (
          <span className="studio-tile-foot">
            {facts && <span className="studio-tile-badge" data-studio-transcript-facts>{facts}</span>}
            {source && <span className="studio-tile-source" data-studio-source>{source}</span>}
          </span>
        )}
      </button>
      <StarButton generation={generation} onToggleFavorite={onToggleFavorite} />
    </div>
  )
}

function JobCard({ tile, now, canceling, retrying, onCancel, onRetry, onRemove }: {
  tile: StudioTile
  now: number
  canceling: boolean
  retrying: boolean
  onCancel: (generation: StudioGeneration) => void
  onRetry: (generation: StudioGeneration) => void
  onRemove: (generation: StudioGeneration) => void
}) {
  const t = useT()
  const { generation } = tile
  const active = isStudioActive(generation.status)
  const source = sourceLine(generation, t)
  const sourceRow = source ? <div className="studio-card-source" title={source} data-studio-source>{source}</div> : null
  const progress = generation.progress !== null && Number.isFinite(generation.progress) ? Math.max(0, Math.min(1, generation.progress)) : null

  if (active) {
    const queued = generation.status === "queued"
    const moving = !queued && progress !== null ? `${Math.round(progress * 100)}%` : formatClock(elapsedSeconds(generation, now))
    const cost = generation.costUsd !== null && generation.costUsd !== undefined && generation.costUsd > 0 ? `≈ ${formatUsd(generation.costUsd)}` : null
    return (
      <div className="studio-card" data-studio-tile={tile.key} data-status={generation.status}>
        <div className="studio-card-model" title={generation.modelLabel}>{generation.modelLabel}</div>
        {sourceRow}
        <div className="studio-card-status">
          {/* Only the word is announced: a clock inside a live region would be read out every second. */}
          <span role="status">{queued ? t("studio.job.queued") : t("studio.job.running")}</span>
          <span className="studio-card-time" aria-hidden="true" data-studio-clock> · {moving}</span>
          {cost && <span className="studio-card-time" data-studio-job-cost> · {cost}</span>}
        </div>
        {queued && generation.error?.message === "studio.error.localRestarted" && <div className="studio-card-time" data-studio-restarted>{t("studio.error.localRestarted")}</div>}
        {progress !== null && !queued && (
          <div className="studio-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
            <span style={{ width: `${progress * 100}%` }} />
          </div>
        )}
        <div className="studio-card-prompt" title={generation.prompt}>{generation.prompt}</div>
        <div className="studio-card-actions">
          <button type="button" className="studio-secondary" disabled={canceling} onClick={() => onCancel(generation)} data-studio-cancel>{t("studio.job.cancel")}</button>
        </div>
      </div>
    )
  }

  const canceled = generation.status === "canceled" || generation.error?.code === "canceled"
  // A "done" job with nothing to show is a failed download as far as the owner is concerned.
  const error = generation.error ?? { code: "download-failed" as const, message: null }
  return (
    <div className="studio-card" data-studio-tile={tile.key} data-status={canceled ? "canceled" : "failed"}>
      <div className="studio-card-model" title={generation.modelLabel}>{generation.modelLabel}</div>
      {sourceRow}
      {canceled ? (
        <div className="studio-card-status">{t("studio.job.canceled")}</div>
      ) : (
        <>
          <div className="studio-card-error" role="alert"><AlertCircle className="size-3.5 shrink-0" /><span>{errorText(error, t)}</span></div>
          <StudioErrorDetail message={error.message} className="is-card" />
        </>
      )}
      <div className="studio-card-prompt" title={generation.prompt}>{generation.prompt}</div>
      <div className="studio-card-actions">
        <button type="button" className="studio-secondary" disabled={retrying} onClick={() => onRetry(generation)} data-studio-retry>{t("common.retry")}</button>
        <button type="button" className="studio-icon-btn is-small" onClick={() => onRemove(generation)} aria-label={t("studio.job.dismiss")} title={t("studio.job.dismiss")} data-studio-dismiss>
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </div>
  )
}
