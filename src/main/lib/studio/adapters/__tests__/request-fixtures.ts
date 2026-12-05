/** Test helpers for the adapter tests: a complete StudioRequest from the few fields a case sets, and the inputs argument. */
import type { StudioInputAudio, StudioInputImage, StudioRequest } from "../types"

export const req = (partial: Partial<StudioRequest> & Pick<StudioRequest, "prompt" | "count">): StudioRequest => ({
  kind: "image", audioKind: null, voice: null, language: null, speed: null, instructions: null, lyrics: null, instrumental: null,
  format: null, timestamps: "none", diarize: false, timeoutMs: 600_000, ...partial,
})

export const inputs = (images: StudioInputImage[] = [], audio: StudioInputAudio | null = null) => ({ images, audio })
export const NEVER_ABORTED = new AbortController().signal
