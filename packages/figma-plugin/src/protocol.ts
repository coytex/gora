/** What the plugin's two halves (the sandboxed code and the UI iframe) say to each other, and the numbers both share. */

/** The ports Gora's desktop receiver may listen on. They are fixed because Figma's manifest wants every dev address spelled out. */
export const GORA_PORTS = [47821, 47822, 47823] as const
export const RECEIVER_BASE = "/gora-figma/v1"
export const CODE_HEADER = "x-gora-code"
export const FORMAT = "gora-figma-export"
export const FORMAT_VERSION = 1

/** Caps: a file that passes them is one Gora can take. Hitting a cap is reported, never silent. */
export const LIMITS = {
  maxNodes: 150_000,
  maxPathBytesPerNode: 400_000,
  maxImageBytes: 24 * 1024 * 1024,
  maxImagesTotalBytes: 120 * 1024 * 1024,
  maxRenders: 60,
  maxRenderSide: 6000,
  maxRendersTotalBytes: 60 * 1024 * 1024,
  maxUsedComponents: 400,
  /** A node count between two yields to Figma. */
  yieldEvery: 250,
  /** JSON text sent from the code half to the UI half in one message. */
  chunkChars: 2_000_000,
}

export type Scope = "selection" | "page" | "all"
export interface ExportOptions { scope: Scope; renders: boolean }
export interface Counts { nodes: number; frames: number; components: number; images: number; variables: number; truncated: boolean }
export type Phase = "count" | "variables" | "nodes" | "components" | "styles" | "images" | "renders" | "pack"

export type ToCode =
  | { type: "ready" }
  | { type: "count"; scope: Scope }
  | { type: "export"; options: ExportOptions; delivery: "send" | "file" }
  | { type: "cancel" }
  | { type: "resize"; height: number }

export type ToUi =
  | { type: "init"; fileName: string; editorType: string }
  | { type: "selection"; names: string[]; total: number; page: string }
  | { type: "counts"; scope: Scope; counts: Counts }
  | { type: "progress"; phase: Phase; done: number; total: number }
  | { type: "result-begin"; delivery: "send" | "file"; name: string }
  | { type: "result-doc"; json: string }
  | { type: "result-blob"; key: string; mime: string; bytes: Uint8Array }
  | { type: "result-end"; summary: ExportSummary }
  | { type: "error"; message: string }
  | { type: "stopped" }

export interface ExportSummary {
  counts: Counts
  images: number
  imageBytes: number
  renders: number
  skipped: Record<string, number>
  warnings: string[]
  truncated: boolean
}

/** The marker `JSON.stringify` leaves where the UI half will put a base64 string (so the code half never builds one huge string). */
export const B64_MARK = "__GORA_B64__"
