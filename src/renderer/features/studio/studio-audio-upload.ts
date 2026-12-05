/**
 * Студия → «Текст из аудио»: getting a recording (or the sound of a video) onto the server. Large files never travel
 * through tRPC as base64 (the frame limits of 2026-11-17): the main process streams the file from the Mac through the
 * resumable /uploads API (a desktop procedure, `uploadAudioInput`), then studio.addAudioInput checks and prepares it.
 *
 * The logic is plain functions over two injected steps (`uploader`, `register`), so it runs in tests without Electron.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { useT } from "../../lib/i18n"
import type { StudioAudioInput } from "../../../shared/studio"
import { audioInputMime, failureText } from "./studio-model"

/** The most Студия takes for one transcript upload (the plan's own cap, tighter than the server's upload limit). */
export const AUDIO_UPLOAD_BYTES_MAX = 200 * 1024 * 1024

export type AudioUploadFailure = "wrong-type" | "too-large" | "no-path" | "unavailable" | "failed"

export class AudioUploadError extends Error {
  constructor(readonly reason: AudioUploadFailure, message?: string) {
    super(message ?? reason)
    this.name = "AudioUploadError"
  }
}

export interface AudioUploader {
  /** Sends the file to the server; resolves with the committed upload's asset id. Progress is 0..1, or null when unknown. */
  upload(file: File, options: { onProgress(fraction: number | null): void; signal: AbortSignal }): Promise<{ assetId: string }>
}

export interface AudioUploadDeps {
  uploader: AudioUploader
  /** studio.addAudioInput: sniffs, probes, enforces the caps. */
  register(assetId: string, signal: AbortSignal): Promise<StudioAudioInput>
}

export type AudioUploadPhase = "uploading" | "registering"

/** Checks a file before a byte is sent: the type, and the size. Null when it is fine. */
export function audioFileProblem(file: Pick<File, "name" | "type" | "size">): AudioUploadFailure | null {
  if (!audioInputMime(file)) return "wrong-type"
  if (file.size <= 0) return "wrong-type"
  if (file.size > AUDIO_UPLOAD_BYTES_MAX) return "too-large"
  return null
}

/** One upload: check, send, register. Throws AudioUploadError for what the owner can fix, anything else as it came. */
export async function uploadStudioAudio(
  file: File,
  deps: AudioUploadDeps,
  options: { signal: AbortSignal; onPhase?(phase: AudioUploadPhase): void; onProgress?(fraction: number | null): void },
): Promise<StudioAudioInput> {
  const problem = audioFileProblem(file)
  if (problem) throw new AudioUploadError(problem)
  options.onPhase?.("uploading")
  const { assetId } = await deps.uploader.upload(file, { signal: options.signal, onProgress: (fraction) => options.onProgress?.(fraction) })
  if (options.signal.aborted) throw new AudioUploadError("failed", "aborted")
  options.onPhase?.("registering")
  return deps.register(assetId, options.signal)
}

type DesktopUpload = { mutate(input: { localPath: string }, options?: { signal?: AbortSignal }): Promise<{ assetId: string }> }

/**
 * The desktop uploader: the file's path on this Mac goes to the main process, which streams it. A browser without a path
 * (the web client) cannot do this yet; it says so instead of sending the bytes through the socket.
 */
export const desktopAudioUploader: AudioUploader = {
  async upload(file, { signal, onProgress }) {
    const path = (window as Window & { webUtils?: { getPathForFile?: (file: File) => string } }).webUtils?.getPathForFile?.(file)
    if (!path) throw new AudioUploadError("no-path")
    // Loaded on use: the logic above runs (and is tested) without the Electron bridge.
    const { trpcClient } = await import("../../lib/trpc")
    const procedure = (trpcClient.studio as unknown as { uploadAudioInput?: DesktopUpload }).uploadAudioInput
    if (!procedure) throw new AudioUploadError("unavailable")
    onProgress(null)
    return procedure.mutate({ localPath: path }, { signal })
  },
}

const registerAudioInput: AudioUploadDeps["register"] = async (assetId, signal) => {
  const { trpcClient } = await import("../../lib/trpc")
  return trpcClient.studio.addAudioInput.mutate({ assetId }, { signal })
}

export type AudioUploadState =
  | { phase: "idle" }
  | { phase: "uploading"; name: string; progress: number | null }
  | { phase: "registering"; name: string }
  | { phase: "error"; name: string; reason: AudioUploadFailure; detail: string | null }

export interface AudioUploadControl {
  state: AudioUploadState
  /** Whether a file is on its way (the form's button waits). */
  busy: boolean
  start(file: File): void
  /** Stops the upload in flight; nothing remains on the form. */
  cancel(): void
  /** Clears an error. */
  dismiss(): void
}

/** The transcript form's upload: one file at a time, cancelable, the result handed to `onReady`. */
export function useStudioAudioUpload(options: { onReady(input: StudioAudioInput): void; deps?: AudioUploadDeps }): AudioUploadControl {
  const t = useT()
  const [state, setState] = useState<AudioUploadState>({ phase: "idle" })
  const run = useRef<{ id: number; abort: AbortController } | null>(null)
  const onReady = useRef(options.onReady)
  onReady.current = options.onReady
  const deps = options.deps ?? { uploader: desktopAudioUploader, register: registerAudioInput }
  const depsRef = useRef(deps)
  depsRef.current = deps

  const cancel = useCallback(() => {
    run.current?.abort.abort()
    run.current = null
    setState({ phase: "idle" })
  }, [])
  useEffect(() => () => { run.current?.abort.abort() }, [])

  const start = useCallback((file: File) => {
    run.current?.abort.abort()
    const abort = new AbortController()
    const id = (run.current?.id ?? 0) + 1
    run.current = { id, abort }
    const current = () => run.current?.id === id
    const name = file.name
    setState({ phase: "uploading", name, progress: null })
    void uploadStudioAudio(file, depsRef.current, {
      signal: abort.signal,
      onPhase: (phase) => { if (current()) setState(phase === "uploading" ? { phase, name, progress: null } : { phase, name }) },
      onProgress: (progress) => { if (current()) setState({ phase: "uploading", name, progress }) },
    }).then((input) => {
      if (!current()) return
      run.current = null
      setState({ phase: "idle" })
      onReady.current(input)
    }).catch((error: unknown) => {
      if (!current()) return
      run.current = null
      if (error instanceof AudioUploadError) setState({ phase: "error", name, reason: error.reason, detail: null })
      else setState({ phase: "error", name, reason: "failed", detail: failureText(error, t) })
    })
  }, [t])

  const dismiss = useCallback(() => setState((now) => (now.phase === "error" ? { phase: "idle" } : now)), [])
  return { state, busy: state.phase === "uploading" || state.phase === "registering", start, cancel, dismiss }
}
