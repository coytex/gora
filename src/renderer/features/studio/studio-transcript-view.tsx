"use client"

import { memo, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { Copy, Download, Search } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import type { StudioTranscript } from "../../../shared/studio"
import { formatClock } from "./studio-model"
import {
  TRANSCRIPT_EXPORTS,
  activeSegmentIndex,
  matchSegments,
  splitByQuery,
  transcriptCopyText,
  transcriptExportBody,
  transcriptFileName,
  viewSegments,
  type TranscriptExportFormat,
} from "./studio-playback-model"
import "./studio-playback.css"

export interface StudioTranscriptViewProps {
  transcript: StudioTranscript
  /** Seconds the source audio is at now (the segment being spoken is marked). */
  currentTime?: number
  /** Click on a segment: put the source audio there. Absent when the recording is gone (the segments are plain text then). */
  onSeek?: (seconds: number) => void
  /** Names the exported files and heads the markdown. */
  createdAt: number
  title: string
}

const EXPORT_KEYS: Record<TranscriptExportFormat, string> = {
  txt: "studioPlayback.transcript.exportTxt",
  srt: "studioPlayback.transcript.exportSrt",
  vtt: "studioPlayback.transcript.exportVtt",
  md: "studioPlayback.transcript.exportMd",
}

/** A client-side file: the browser saves it, nothing goes through the server. */
export function saveTextFile(name: string, body: string, mime: string): void {
  const blob = new Blob([body], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.rel = "noopener"
  document.body.appendChild(link)
  link.click()
  link.remove()
  // The click has started the download: the URL is not needed after this turn.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const Segment = memo(function Segment({ index, start, speaker, text, query, active, seekable, onSeek, seekLabel }: {
  index: number
  start: number
  speaker: string | null
  text: string
  query: string
  active: boolean
  seekable: boolean
  onSeek?: (seconds: number) => void
  seekLabel: string
}) {
  const parts = splitByQuery(text, query)
  const body = parts.length === 1 ? text : parts.map((part, at) => (at % 2 === 1 ? <mark key={at}>{part}</mark> : part))
  return (
    <li className={cn("studio-segment", active && "is-active")} data-studio-segment={index} data-active={active || undefined}>
      {seekable ? (
        <button type="button" className="studio-segment-time" onClick={() => onSeek?.(start)} title={seekLabel} aria-label={seekLabel} data-studio-seek>{formatClock(Math.floor(start))}</button>
      ) : (
        <span className="studio-segment-time is-plain">{formatClock(Math.floor(start))}</span>
      )}
      <p className="studio-segment-text">{speaker && <strong className="studio-segment-speaker">{speaker}: </strong>}{body}</p>
    </li>
  )
})

/** What was said: timed fragments that jump the source audio, a search, «copy all» and the files to save. */
export function StudioTranscriptView({ transcript, currentTime = 0, onSeek, createdAt, title }: StudioTranscriptViewProps) {
  const t = useT()
  const [query, setQuery] = useState("")
  const [menu, setMenu] = useState(false)
  const segments = useMemo(() => viewSegments(transcript), [transcript])
  const timed = transcript.segments.length > 0
  const hits = useMemo(() => matchSegments(segments, query), [segments, query])
  const searching = query.trim().length > 0
  const active = timed && onSeek ? activeSegmentIndex(segments, currentTime) : -1
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setQuery(""); setMenu(false) }, [transcript])
  useEffect(() => {
    if (!menu) return
    const close = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenu(false) }
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); setMenu(false) } }
    document.addEventListener("mousedown", close)
    document.addEventListener("keydown", key, true)
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key, true) }
  }, [menu])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(transcriptCopyText(transcript))
      toast.success(t("studioPlayback.transcript.copied"))
    } catch {
      toast.error(t("studioPlayback.transcript.copyFailed"))
    }
  }
  const save = (format: TranscriptExportFormat) => {
    setMenu(false)
    try {
      const file = transcriptExportBody(transcript, format, title)
      saveTextFile(transcriptFileName(createdAt, file.extension), file.body, file.mime)
    } catch {
      toast.error(t("studioPlayback.transcript.exportFailed"))
    }
  }

  return (
    <div className="studio-transcript" data-studio-transcript>
      <div className="studio-transcript-tools">
        <label className="studio-transcript-search">
          <Search className="size-3.5" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("studioPlayback.transcript.searchPlaceholder")}
            aria-label={t("studioPlayback.transcript.search")}
            data-studio-transcript-search
          />
        </label>
        {searching && <span className="studio-transcript-count" role="status" data-studio-transcript-count>{hits.length > 0 ? t("studioPlayback.transcript.matches", { count: hits.length }) : t("studioPlayback.transcript.noMatches")}</span>}
        <button type="button" className="studio-icon-btn" onClick={() => void copy()} aria-label={t("studioPlayback.transcript.copy")} title={t("studioPlayback.transcript.copy")} data-studio-transcript-copy>
          <Copy className="size-4" />
        </button>
        <div className="studio-transcript-export" ref={menuRef}>
          <button type="button" className="studio-icon-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((value) => !value)} aria-label={t("studioPlayback.transcript.export")} title={t("studioPlayback.transcript.export")} data-studio-transcript-export>
            <Download className="size-4" />
          </button>
          {menu && (
            <div className="studio-transcript-menu" role="menu">
              {TRANSCRIPT_EXPORTS.map((format) => (
                <button key={format} type="button" role="menuitem" onClick={() => save(format)} data-studio-export={format}>{t(EXPORT_KEYS[format])}</button>
              ))}
            </div>
          )}
        </div>
      </div>

      {transcript.truncated && <p className="studio-transcript-note" data-studio-transcript-truncated>{t("studioPlayback.transcript.truncated")}</p>}
      {segments.length === 0 ? (
        <p className="studio-transcript-empty">{t("studioPlayback.transcript.empty")}</p>
      ) : (
        <ol className="studio-segments" data-studio-segments>
          {hits.map((index) => {
            const segment = segments[index]!
            return (
              <Segment
                key={index}
                index={index}
                start={segment.start}
                speaker={segment.speaker}
                text={segment.text}
                query={query}
                active={index === active}
                seekable={timed && Boolean(onSeek)}
                onSeek={onSeek}
                seekLabel={t("studioPlayback.transcript.seek", { time: formatClock(Math.floor(segment.start)) })}
              />
            )
          })}
        </ol>
      )}
    </div>
  )
}
