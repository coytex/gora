import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { blobToBase64, getAudioFormat, useVoiceRecording } from "../../../../../lib/hooks/use-voice-recording"
import { translate } from "../../../../../lib/i18n"
import { trpc } from "../../../../../lib/trpc"

/** Tap to start, tap to stop: the recording is transcribed by the same `voice.transcribe` the chat composer uses. */
export function useVoiceDictation(onText: (text: string) => void) {
  const { isRecording, startRecording, stopRecording } = useVoiceRecording()
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const availability = trpc.voice.isAvailable.useQuery(undefined, { staleTime: 60_000 })
  const transcribe = trpc.voice.transcribe.useMutation()
  const canRecord = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia

  const toggle = useCallback(async () => {
    if (busy) return
    if (!isRecording) {
      try { await startRecording() } catch (error) { toast.error(error instanceof Error ? error.message : translate("phoneHome.home.recordFailed")) }
      return
    }
    setBusy(true)
    try {
      const blob = await stopRecording()
      if (blob.size < 1000 || !alive.current) return
      const result = await transcribe.mutateAsync({ audio: await blobToBase64(blob), format: getAudioFormat(blob.type) })
      const spoken = result.text?.replace(/\s+/g, " ").trim()
      if (!alive.current) return
      if (spoken) onText(spoken)
      else toast.info(translate("phoneHome.home.noSpeech"))
    } catch {
      toast.error(translate("phoneHome.home.transcribeFailed"))
    } finally {
      if (alive.current) setBusy(false)
    }
  }, [busy, isRecording, startRecording, stopRecording, transcribe, onText])

  return { available: canRecord && (availability.data?.available ?? false), recording: isRecording, busy, toggle }
}
