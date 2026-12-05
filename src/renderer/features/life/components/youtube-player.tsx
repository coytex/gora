"use client"

import { useEffect, useState } from "react"
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileAudio,
  FileVideo,
  Play,
  X,
} from "../../../icons/gora"
import { IconAction } from "../../../components/ui/icon-action"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"

export interface VideoLink {
  id: string
  url: string
}

/**
 * Pull every YouTube video id out of an arbitrary blob of text.
 */
export function extractYouTubeId(url: string): string | null {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
  ]
  for (const p of patterns) {
    const m = url.match(p)
    if (m) return m[1]
  }
  return null
}

export function findYouTubeLinks(text: string): VideoLink[] {
  if (!text) return []
  const re =
    /(https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)[^\s<>"']+)/g
  const matches = text.match(re) || []
  const links: VideoLink[] = []
  for (const url of matches) {
    const id = extractYouTubeId(url)
    if (id && !links.find((l) => l.id === id)) links.push({ id, url })
  }
  return links
}

/** Direct embed — more reliable in Electron than youtube.com/iframe_api + YT.Player. */
function youtubeEmbedSrc(videoId: string): string {
  const params = new URLSearchParams({
    modestbranding: "1",
    playsinline: "1",
    rel: "0",
    // Helps Electron avoid YT Error 153 (missing/blocked referrer)
    origin:
      typeof window !== "undefined"
        ? window.location.origin
        : "http://localhost:5173",
  })
  return `https://www.youtube-nocookie.com/embed/${videoId}?${params.toString()}`
}

type YouTubePlayerProps = {
  videos: VideoLink[]
  visible: boolean
  onClose: () => void
  /** Download via yt-dlp — keeps the link in the entry body */
  onDownload?: (url: string, format: "audio" | "video") => void
  downloading?: boolean
}

export function YouTubePlayer({
  videos,
  visible,
  onClose,
  onDownload,
  downloading,
}: YouTubePlayerProps) {
  const [idx, setIdx] = useState(0)

  useEffect(() => {
    if (idx >= videos.length) setIdx(0)
  }, [videos.length, idx])

  if (!visible || videos.length === 0) return null

  const current = videos[Math.min(idx, videos.length - 1)]
  if (!current) return null

  const label = videos.length > 1 ? `${idx + 1}/${videos.length}` : ""
  const prev = () => setIdx((i) => Math.max(0, i - 1))
  const next = () => setIdx((i) => Math.min(videos.length - 1, i + 1))

  return (
    <DesktopPanel
      current={current}
      videos={videos}
      idx={idx}
      setIdx={setIdx}
      label={label}
      onPrev={prev}
      onNext={next}
      onClose={onClose}
      onDownload={onDownload}
      downloading={downloading}
    />
  )
}

function DesktopPanel({
  current,
  videos,
  idx,
  setIdx,
  label,
  onPrev,
  onNext,
  onClose,
  onDownload,
  downloading,
}: {
  current: VideoLink
  videos: VideoLink[]
  idx: number
  setIdx: (i: number) => void
  label: string
  onPrev: () => void
  onNext: () => void
  onClose: () => void
  onDownload?: (url: string, format: "audio" | "video") => void
  downloading?: boolean
}) {
  const t = useT()
  return (
    <div className="flex w-[280px] shrink-0 flex-col gap-2 border-l border-border/50 p-2">
      <div className="flex flex-row items-center gap-2">
        <Play className="h-4 w-4 text-muted-foreground" />
        <span className="text-meta font-medium text-muted-foreground">
          {t("uiMisc.misc.videoLabel", { label })}
        </span>
        <div className="flex-1" />
        {videos.length > 1 && (
          <>
            <button
              type="button"
              onClick={onPrev}
              disabled={idx === 0}
              className="rounded-sm p-1 text-muted-foreground hover:bg-foreground/[0.06] disabled:opacity-40"
              aria-label={t("life.youtube.previous")}
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onNext}
              disabled={idx === videos.length - 1}
              className="rounded-sm p-1 text-muted-foreground hover:bg-foreground/[0.06] disabled:opacity-40"
              aria-label={t("life.youtube.next")}
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </>
        )}
        <button
          type="button"
          onClick={onClose}
          className="rounded-sm p-1 text-muted-foreground hover:bg-foreground/[0.06]"
          aria-label={t("life.youtube.closePlayer")}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
        <iframe
          key={current.id}
          title={`YouTube ${current.id}`}
          src={youtubeEmbedSrc(current.id)}
          className="absolute inset-0 h-full w-full border-0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>

      <a
        href={current.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex h-8 items-center justify-center gap-2 rounded-md bg-foreground text-meta font-semibold text-background transition-opacity hover:opacity-90"
      >
        <ExternalLink className="h-3 w-3" />
        <span>{t("uiMisc.misc.openYoutube")}</span>
      </a>

      {onDownload && (
        <div className="flex gap-1">
          <IconAction label={t("life.youtube.downloadAudio")} disabled={downloading} onClick={() => onDownload(current.url, "audio")}>
            <FileAudio />
          </IconAction>
          <IconAction label={t("life.youtube.downloadVideo")} disabled={downloading} onClick={() => onDownload(current.url, "video")}>
            <FileVideo />
          </IconAction>
        </div>
      )}

      {videos.length > 1 && (
        <div className="mt-1 flex flex-col gap-1">
          {videos.map((v, i) => (
            <button
              key={v.id}
              type="button"
              onClick={() => setIdx(i)}
              className={cn(
                "flex flex-row items-center gap-2 rounded-md p-2 text-left transition-colors",
                i === idx
                  ? "bg-foreground/[0.06]"
                  : "hover:bg-foreground/[0.04]",
              )}
            >
              <img
                src={`https://img.youtube.com/vi/${v.id}/mqdefault.jpg`}
                alt=""
                className="h-8 w-14 shrink-0 rounded-sm object-cover"
              />
              <span className="truncate text-meta text-muted-foreground">
                {t("uiMisc.misc.videoN", { n: i + 1 })}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
