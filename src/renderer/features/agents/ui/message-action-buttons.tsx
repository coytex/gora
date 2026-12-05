"use client"

import { useT } from "../../../lib/i18n"
import { memo, useState, useRef, useCallback, useEffect } from "react"
import { useAtom, useSetAtom } from "jotai"
import {
  CheckIcon,
  CopyIcon,
  IconSpinner,
  PauseIcon,
  VolumeIcon,
} from "../../../components/ui/icons"
import { cn } from "../../../lib/utils"
import { apiFetch } from "../../../lib/api-fetch"
import { useHaptic } from "../hooks/use-haptic"
import { displayText } from "../../../../shared/device-context"
import {
  ttsPlaybackRateAtom,
  setTtsPlaybackRateAtom,
  PLAYBACK_SPEEDS,
  type PlaybackSpeed,
} from "../stores/message-store"

// ============================================================================
// COPY BUTTON - Memoized component for copying text
// ============================================================================

interface CopyButtonProps {
  text: string
}

export const CopyButton = memo(function CopyButton({
  text,
}: CopyButtonProps) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const { trigger: triggerHaptic } = useHaptic()

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text)
    triggerHaptic("medium")
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }, [text, triggerHaptic])

  return (
    <button
      onClick={handleCopy}
      aria-label={copied ? t("common.copied") : t("chat.messageActions.copy")}
      className="p-1 rounded-md transition-colors hover:bg-accent"
    >
      <div className="relative w-4 h-4">
        <CopyIcon
          className={cn(
            "absolute inset-0 w-4 h-4 text-muted-foreground transition-opacity",
            copied ? "opacity-0" : "opacity-100",
          )}
        />
        <CheckIcon
          className={cn(
            "absolute inset-0 w-4 h-4 text-muted-foreground transition-opacity",
            copied ? "opacity-100" : "opacity-0",
          )}
        />
      </div>
    </button>
  )
})

// ============================================================================
// PLAY BUTTON - TTS with streaming support, uses Jotai for playback rate
// ============================================================================

type PlayButtonState = "idle" | "loading" | "playing"

interface PlayButtonProps {
  text: string
}

export const PlayButton = memo(function PlayButton({
  text,
}: PlayButtonProps) {
  const t = useT()
  const [state, setState] = useState<PlayButtonState>("idle")
  const [playbackRate] = useAtom(ttsPlaybackRateAtom)
  const setPlaybackRate = useSetAtom(setTtsPlaybackRateAtom)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const mediaSourceRef = useRef<MediaSource | null>(null)
  const sourceBufferRef = useRef<SourceBuffer | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const chunkCountRef = useRef(0)

  // Update playback rate when it changes
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate
    }
  }, [playbackRate])

  const cleanup = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    if (audioRef.current) {
      audioRef.current.pause()
      if (audioRef.current.src) {
        URL.revokeObjectURL(audioRef.current.src)
      }
    }
    if (
      mediaSourceRef.current &&
      mediaSourceRef.current.readyState === "open"
    ) {
      try {
        mediaSourceRef.current.endOfStream()
      } catch {
        // Ignore errors during cleanup
      }
    }
    audioRef.current = null
    mediaSourceRef.current = null
    sourceBufferRef.current = null
    chunkCountRef.current = 0
  }, [])

  const playWithStreaming = useCallback(async () => {
    const mediaSource = new MediaSource()
    mediaSourceRef.current = mediaSource

    const audio = new Audio()
    audioRef.current = audio

    audio.src = URL.createObjectURL(mediaSource)

    audio.onended = () => {
      cleanup()
      setState("idle")
    }

    audio.onerror = () => {
      cleanup()
      setState("idle")
    }

    // Track if we've already started playing
    let hasStartedPlaying = false

    // Start playback when browser has enough data (canplay event)
    audio.oncanplay = async () => {
      if (hasStartedPlaying) return
      hasStartedPlaying = true
      try {
        await audio.play()
        audio.playbackRate = playbackRate
        setState("playing")
      } catch {
        cleanup()
        setState("idle")
      }
    }

    // Wait for MediaSource to open
    await new Promise<void>((resolve, reject) => {
      mediaSource.addEventListener("sourceopen", () => resolve(), {
        once: true,
      })
      mediaSource.addEventListener(
        "error",
        () => reject(new Error("MediaSource error")),
        {
          once: true,
        },
      )
    })

    const sourceBuffer = mediaSource.addSourceBuffer("audio/mpeg")
    sourceBufferRef.current = sourceBuffer

    // Create abort controller for this request
    abortControllerRef.current = new AbortController()

    const response = await apiFetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: abortControllerRef.current.signal,
    })

    if (!response.ok) {
      throw new Error("TTS request failed")
    }

    if (!response.body) {
      throw new Error("No response body")
    }

    const reader = response.body.getReader()
    const pendingChunks: Uint8Array[] = []
    let isAppending = false

    const appendNextChunk = () => {
      if (
        isAppending ||
        pendingChunks.length === 0 ||
        !sourceBufferRef.current ||
        sourceBufferRef.current.updating
      ) {
        return
      }

      isAppending = true
      const chunk = pendingChunks.shift()!
      try {
        // Use ArrayBuffer.isView to ensure TypeScript knows this is a valid BufferSource
        const buffer = new Uint8Array(chunk.buffer.slice(0)) as BufferSource
        sourceBufferRef.current.appendBuffer(buffer)
      } catch {
        // Buffer might be full or source closed
        isAppending = false
      }
    }

    sourceBuffer.addEventListener("updateend", () => {
      isAppending = false
      appendNextChunk()
    })

    // Read stream chunks
    const processStream = async () => {
      while (true) {
        const { done, value } = await reader.read()

        if (done) {
          // Wait for all pending chunks to be appended
          while (pendingChunks.length > 0 || sourceBuffer.updating) {
            await new Promise((r) => setTimeout(r, 50))
          }
          if (mediaSource.readyState === "open") {
            try {
              mediaSource.endOfStream()
            } catch {
              // Ignore
            }
          }
          break
        }

        if (value) {
          chunkCountRef.current++
          pendingChunks.push(value)
          appendNextChunk()
        }
      }
    }

    // Start processing stream - playback will start via canplay event
    processStream()
  }, [text, playbackRate, cleanup])

  const playWithFallback = useCallback(async () => {
    abortControllerRef.current = new AbortController()

    const response = await apiFetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: abortControllerRef.current.signal,
    })

    if (!response.ok) {
      throw new Error("TTS request failed")
    }

    const audioBlob = await response.blob()
    const audioUrl = URL.createObjectURL(audioBlob)

    const audio = new Audio(audioUrl)
    audioRef.current = audio

    audio.onended = () => {
      cleanup()
      setState("idle")
    }

    audio.onerror = () => {
      cleanup()
      setState("idle")
    }

    await audio.play()
    // Set playback rate AFTER play() - browser resets it when setting src
    audio.playbackRate = playbackRate
    setState("playing")
  }, [text, playbackRate, cleanup])

  const handlePlay = useCallback(async () => {
    // If playing, stop the audio
    if (state === "playing") {
      cleanup()
      setState("idle")
      return
    }

    // If loading, cancel and reset
    if (state === "loading") {
      cleanup()
      setState("idle")
      return
    }

    // Start loading
    setState("loading")
    chunkCountRef.current = 0

    try {
      // Check if MediaSource is supported for streaming
      const supportsMediaSource =
        typeof MediaSource !== "undefined" &&
        MediaSource.isTypeSupported("audio/mpeg")

      if (supportsMediaSource) {
        // Use streaming approach with MediaSource API
        await playWithStreaming()
      } else {
        // Fallback: wait for full response (Safari, older browsers)
        await playWithFallback()
      }
    } catch (error) {
      if ((error as Error).name !== "AbortError") {
        console.error("[PlayButton] TTS error:", error)
      }
      cleanup()
      setState("idle")
    }
  }, [state, cleanup, playWithStreaming, playWithFallback])

  // Cleanup on unmount
  useEffect(() => {
    return cleanup
  }, [cleanup])

  const handleSpeedChange = useCallback(() => {
    const currentIndex = PLAYBACK_SPEEDS.indexOf(playbackRate)
    const nextIndex = (currentIndex + 1) % PLAYBACK_SPEEDS.length
    setPlaybackRate(PLAYBACK_SPEEDS[nextIndex]!)
  }, [playbackRate, setPlaybackRate])

  return (
    <div className="relative flex items-center">
      <button
        onClick={handlePlay}
        aria-label={state === "playing" ? t("chat.messageActions.pause") : t("chat.messageActions.speak")}
        className={cn(
          "p-1 rounded-md transition-colors hover:bg-accent",
          state === "loading" && "cursor-wait",
        )}
      >
        <div className="relative w-4 h-4">
          {state === "loading" ? (
            <IconSpinner className="w-4 h-4 text-muted-foreground animate-spin" />
          ) : state === "playing" ? (
            <PauseIcon className="w-4 h-4 text-muted-foreground" />
          ) : (
            <VolumeIcon className="w-4 h-4 text-muted-foreground" />
          )}
        </div>
      </button>

      {/* Speed selector - cyclic button with animation, only visible when playing */}
      {state === "playing" && (
        <button
          onClick={handleSpeedChange}
          aria-label={t("chat.messageActions.speed", { rate: playbackRate })}
          className="p-1 rounded-md transition-[background-color,opacity] hover:bg-accent opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100"
        >
          <div className="relative w-4 h-4 flex items-center justify-center">
            {PLAYBACK_SPEEDS.map((speed) => (
              <span
                key={speed}
                className={cn(
                  "absolute inset-0 flex items-center justify-center text-meta font-medium text-muted-foreground transition-opacity",
                  speed === playbackRate ? "opacity-100" : "opacity-0",
                )}
              >
                {speed}x
              </span>
            ))}
          </div>
        </button>
      )}
    </div>
  )
})

// ============================================================================
// HELPER - Get text content from message
// ============================================================================

export function getMessageTextContent(msg: any): string {
  if (!msg?.parts) return ""
  return msg.parts
    .filter((p: any) => p.type === "text")
    .map((p: any) => displayText(p.text || ""))
    .join("\n")
}
