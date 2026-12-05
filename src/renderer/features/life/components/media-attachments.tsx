"use client"

import { useEffect, useRef, useState } from "react"
import {
  FileIcon,
  FileVideo,
  Pause,
  Play,
  Paperclip,
  Volume2,
  X,
} from "../../../icons/gora"
import { IconAction } from "../../../components/ui/icon-action"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"

export type DiaryAttachment = {
  id: string
  url: string
  type: "image" | "video" | "audio" | "file"
  name: string
  size: number
  duration?: number
  sourceUrl?: string
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, "0")}`
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function ImageAttachment({
  att,
  onRemove,
}: {
  att: DiaryAttachment
  onRemove?: () => void
}) {
  const [fullscreen, setFullscreen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setFullscreen(true)}
        className="relative h-20 w-20 shrink-0 overflow-hidden rounded-md bg-foreground/[0.04]"
      >
        <img src={att.url} alt={att.name} className="h-full w-full object-cover" />
        {onRemove && (
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.stopPropagation()
                onRemove()
              }
            }}
            className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/65 text-white"
          >
            <X className="h-3 w-3" />
          </span>
        )}
      </button>
      {fullscreen && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90"
          onClick={() => setFullscreen(false)}
        >
          <button
            type="button"
            className="absolute right-4 top-4 rounded-full bg-white/15 p-2 text-white"
            onClick={() => setFullscreen(false)}
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={att.url}
            alt={att.name}
            className="max-h-[80vh] max-w-[90vw] object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  )
}

function AudioAttachment({
  att,
  onRemove,
}: {
  att: DiaryAttachment
  onRemove?: () => void
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)

  useEffect(() => {
    return () => {
      audioRef.current?.pause()
    }
  }, [])

  const toggle = () => {
    if (!audioRef.current) {
      const audio = new Audio(att.url)
      audioRef.current = audio
      audio.ontimeupdate = () => {
        if (audio.duration) setProgress(audio.currentTime / audio.duration)
      }
      audio.onended = () => {
        setPlaying(false)
        setProgress(0)
      }
    }
    const audio = audioRef.current
    if (playing) {
      audio.pause()
      setPlaying(false)
    } else {
      void audio.play()
      setPlaying(true)
    }
  }

  return (
    <div className="flex min-w-[200px] flex-1 items-center gap-3 rounded-lg border border-hairline-strong bg-foreground/[0.02] px-3 py-2">
      <button
        type="button"
        onClick={toggle}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-foreground"
      >
        {playing ? (
          <Pause className="h-4 w-4" />
        ) : (
          <Play className="h-4 w-4 translate-x-[1px]" />
        )}
      </button>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2">
          <Volume2 className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="truncate text-meta font-medium">{att.name}</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-foreground/[0.06]">
          <div
            className="h-full rounded-full bg-foreground/40"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
        <div className="text-meta text-muted-foreground">
          {att.duration ? `${formatDuration(att.duration)} · ` : ""}
          {formatSize(att.size)}
          {att.sourceUrl ? " · YouTube" : ""}
        </div>
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="rounded-sm p-1 text-muted-foreground hover:bg-foreground/[0.06]"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

function VideoAttachment({
  att,
  onRemove,
}: {
  att: DiaryAttachment
  onRemove?: () => void
}) {
  return (
    <div className="relative w-full max-w-md overflow-hidden rounded-lg">
      <video
        src={att.url}
        controls
        preload="metadata"
        className="max-h-60 w-full rounded-lg bg-black"
      />
      <div className="mt-1 flex items-center gap-2 text-meta text-muted-foreground">
        <FileVideo className="h-3 w-3" />
        <span className="truncate">{att.name}</span>
        <span>· {formatSize(att.size)}</span>
        {att.sourceUrl ? <span>· YouTube</span> : null}
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  )
}

function FileAttachment({
  att,
  onRemove,
}: {
  att: DiaryAttachment
  onRemove?: () => void
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-hairline-strong bg-foreground/[0.02] px-3 py-2">
      <FileIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-meta font-medium">{att.name}</div>
        <div className="text-meta text-muted-foreground">
          {formatSize(att.size)}
        </div>
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="rounded-sm p-1 text-muted-foreground hover:bg-foreground/[0.06]"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

type MediaAttachmentsProps = {
  attachments: DiaryAttachment[]
  editable?: boolean
  onRemove?: (attachmentId: string) => void
  onAttach?: () => void
  className?: string
}

export function MediaAttachments({
  attachments,
  editable,
  onRemove,
  onAttach,
  className,
}: MediaAttachmentsProps) {
  const t = useT()
  const images = attachments.filter((a) => a.type === "image")
  const videos = attachments.filter((a) => a.type === "video")
  const audios = attachments.filter((a) => a.type === "audio")
  const files = attachments.filter((a) => a.type === "file")

  if (!attachments.length && !onAttach) return null

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex items-center gap-2">
        <span className="text-meta font-medium text-muted-foreground">
          {t("life.attachments.title")}
        </span>
        {onAttach && (
          <IconAction label={t("life.attachments.attach")} size="sm" onClick={onAttach}>
            <Paperclip />
          </IconAction>
        )}
      </div>

      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((att) => (
            <ImageAttachment
              key={att.id}
              att={att}
              onRemove={
                editable ? () => onRemove?.(att.id) : undefined
              }
            />
          ))}
        </div>
      )}

      {videos.map((att) => (
        <VideoAttachment
          key={att.id}
          att={att}
          onRemove={editable ? () => onRemove?.(att.id) : undefined}
        />
      ))}

      <div className="flex flex-wrap gap-2">
        {audios.map((att) => (
          <AudioAttachment
            key={att.id}
            att={att}
            onRemove={editable ? () => onRemove?.(att.id) : undefined}
          />
        ))}
      </div>

      {files.map((att) => (
        <FileAttachment
          key={att.id}
          att={att}
          onRemove={editable ? () => onRemove?.(att.id) : undefined}
        />
      ))}
    </div>
  )
}

export function parseDiaryAttachments(raw: unknown): DiaryAttachment[] {
  if (Array.isArray(raw)) {
    return raw.filter(
      (a): a is DiaryAttachment =>
        !!a &&
        typeof a === "object" &&
        typeof (a as DiaryAttachment).id === "string" &&
        typeof (a as DiaryAttachment).url === "string",
    )
  }
  if (typeof raw === "string" && raw) {
    try {
      return parseDiaryAttachments(JSON.parse(raw))
    } catch {
      return []
    }
  }
  return []
}
