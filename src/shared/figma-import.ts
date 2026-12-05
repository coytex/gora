/** What the Gora Export plugin's receiver (desktop main process) hands to the window, and the limits both sides share. */
export const FIGMA_RECEIVER_PORTS = [47821, 47822, 47823] as const
export const FIGMA_RECEIVER_BASE = "/gora-figma/v1"
export const FIGMA_CODE_HEADER = "x-gora-code"
export const FIGMA_MAX_UPLOAD_BYTES = 200 * 1024 * 1024
export const FIGMA_RECEIVER_TTL_MS = 10 * 60 * 1000
export const FIGMA_MAX_WRONG_CODES = 5

export interface FigmaReceiverStarted { port: number; code: string; expiresAt: number }
export interface FigmaReceivedFile { path: string; bytes: Uint8Array }
/** The upload, split: `json` is the export without the image bytes (they are `media` files its `gora.images[hash].file` names). */
export interface FigmaReceived { name: string; json: string; media: FigmaReceivedFile[]; bytes: number; frames: number; images: number }
export type FigmaReceiverClosed = "received" | "stopped" | "expired" | "too_many_attempts" | "error"

export interface GoraFigmaImportApi {
  start(): Promise<FigmaReceiverStarted>
  stop(): Promise<void>
  /** Shows the plugin's folder (manifest.json) in Finder / Explorer; false when the folder is missing. */
  revealPlugin(): Promise<boolean>
  onReceived(callback: (payload: FigmaReceived) => void): () => void
  onClosed(callback: (reason: FigmaReceiverClosed) => void): () => void
}

declare global {
  interface Window {
    /** Present in the desktop app: the loopback receiver of the Gora Export Figma plugin. */
    goraFigmaImport?: GoraFigmaImportApi
  }
}
