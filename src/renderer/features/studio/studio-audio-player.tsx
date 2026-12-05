"use client"

import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties } from "react"
import { Pause, Play } from "../../icons/gora"
import { StudioAudioIcon, StudioMusicIcon, StudioSoundIcon, StudioSpeechIcon } from "../../icons/gora/studio-audio"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import type { StudioAudioKind } from "../../../shared/studio"
import { formatClock, studioAssetUrl } from "./studio-model"
import "./studio-playback.css"

/** Only one sound plays at a time in Студия: starting one stops the one before it. */
let current: HTMLMediaElement | null = null
export function claimPlayback(element: HTMLMediaElement): void {
  if (current && current !== element) current.pause()
  current = element
}
export function releasePlayback(element: HTMLMediaElement): void {
  if (current === element) current = null
}

type IconComponent = typeof StudioAudioIcon
const AUDIO_ICONS: Record<StudioAudioKind, IconComponent> = { speech: StudioSpeechIcon, music: StudioMusicIcon, sfx: StudioSoundIcon }
/** The icon of a kind of sound (the general one when the kind is not known). */
export const audioKindIcon = (audioKind: StudioAudioKind | null | undefined): IconComponent => (audioKind ? AUDIO_ICONS[audioKind] : null) ?? StudioAudioIcon

/**
 * The player of the viewer, the chat note and the upload preview: a Gora one (round play button, a thin accent track, «0:00 / 0:09»)
 * over a hidden <audio> that reads the stored file (the asset protocol answers Range requests, so seeking works). The ref gives
 * the element to a transcript that seeks it.
 */
export const StudioAudioPlayer = forwardRef<HTMLAudioElement, {
  assetId: string
  label?: string
  className?: string
  /** The length the generation recorded: shown until the file says its own (some streams report none). */
  durationSec?: number | null
  onTimeUpdate?: (seconds: number) => void
  /** The file cannot be played (it is gone): the caller may say so in its own place. */
  onFailed?: () => void
}>(function StudioAudioPlayer({ assetId, label, className, durationSec, onTimeUpdate, onFailed }, ref) {
  const t = useT()
  const inner = useRef<HTMLAudioElement>(null)
  const [failed, setFailed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState(durationSec && durationSec > 0 ? durationSec : 0)
  useImperativeHandle(ref, () => inner.current as HTMLAudioElement, [])
  useEffect(() => { setFailed(false); setPlaying(false); setTime(0); setLength(durationSec && durationSec > 0 ? durationSec : 0) }, [assetId, durationSec])
  useEffect(() => {
    const element = inner.current
    return () => { if (element) { element.pause(); releasePlayback(element) } }
  }, [])
  if (failed) return <p className={cn("studio-player-failed", className)} role="alert">{t("studioPlayback.player.failed")}</p>
  const total = length > 0 ? length : Math.max(time, 0)
  const toggle = () => {
    const element = inner.current
    if (!element) return
    if (!element.paused) { element.pause(); return }
    claimPlayback(element)
    void Promise.resolve(element.play()).catch(() => { setFailed(true); onFailed?.() })
  }
  const name = label ? t("studioPlayback.player.label", { name: label }) : undefined
  return (
    <div className={cn("studio-player", playing && "is-playing", className)} role="group" aria-label={name} data-studio-player>
      <audio
        ref={inner}
        key={assetId}
        src={studioAssetUrl(assetId)}
        preload="metadata"
        onPlay={(event) => { claimPlayback(event.currentTarget); setPlaying(true) }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onLoadedMetadata={(event) => { const d = event.currentTarget.duration; if (Number.isFinite(d) && d > 0) setLength(d) }}
        onDurationChange={(event) => { const d = event.currentTarget.duration; if (Number.isFinite(d) && d > 0) setLength(d) }}
        onTimeUpdate={(event) => { setTime(event.currentTarget.currentTime); onTimeUpdate?.(event.currentTarget.currentTime) }}
        onError={() => { setFailed(true); onFailed?.() }}
      />
      <button type="button" className="studio-player-btn" onClick={toggle} aria-label={t(playing ? "studioPlayback.player.pause" : "studioPlayback.player.play")} aria-pressed={playing} data-studio-player-toggle>
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
      </button>
      <input
        type="range"
        className="studio-player-track"
        min={0}
        max={total > 0 ? total : 1}
        step="any"
        value={Math.min(time, total > 0 ? total : 1)}
        style={{ "--studio-player-fill": `${total > 0 ? Math.min(100, (time / total) * 100) : 0}%` } as CSSProperties}
        aria-label={name}
        aria-valuetext={`${formatClock(time)} / ${formatClock(total)}`}
        disabled={total <= 0}
        onChange={(event) => { const element = inner.current; const value = Number(event.target.value); if (element) element.currentTime = value; setTime(value) }}
      />
      <span className="studio-player-time">{formatClock(time)} / {formatClock(total)}</span>
    </div>
  )
})

/**
 * The play button on a gallery tile. The file is not requested until the first press; a second tile stops the first.
 * Its own element: a button inside the tile's «open» button would be invalid.
 */
export function StudioPlayButton({ assetId, className }: { assetId: string; className?: string }) {
  const t = useT()
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => () => {
    const element = audio.current
    if (element) { element.pause(); releasePlayback(element) }
  }, [])
  // A different file is a different sound.
  useEffect(() => {
    const element = audio.current
    if (element) { element.pause(); releasePlayback(element) }
    audio.current = null
    setPlaying(false)
    setProgress(0)
    setFailed(false)
  }, [assetId])

  const toggle = () => {
    let element = audio.current
    if (!element) {
      element = new Audio(studioAssetUrl(assetId))
      element.preload = "none"
      element.addEventListener("play", () => setPlaying(true))
      element.addEventListener("pause", () => setPlaying(false))
      element.addEventListener("ended", () => { setPlaying(false); setProgress(0) })
      element.addEventListener("timeupdate", () => { if (element!.duration > 0) setProgress(element!.currentTime / element!.duration) })
      element.addEventListener("error", () => { setPlaying(false); setFailed(true) })
      audio.current = element
    }
    if (!element.paused) { element.pause(); return }
    setFailed(false)
    claimPlayback(element)
    // A refused play() (the file is gone, or the platform said no) is the same failure as an error event.
    void Promise.resolve(element.play()).catch(() => { setPlaying(false); setFailed(true) })
  }
  const label = failed ? t("studioPlayback.player.failed") : t(playing ? "studioPlayback.player.pause" : "studioPlayback.player.play")
  return (
    <button
      type="button"
      className={cn("studio-play", playing && "is-playing", failed && "is-failed", className)}
      style={{ "--studio-play-progress": `${Math.round(progress * 100)}%` } as CSSProperties}
      aria-pressed={playing}
      aria-label={label}
      title={label}
      onClick={toggle}
      data-studio-play
    >
      {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
    </button>
  )
}
