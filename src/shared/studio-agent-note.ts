/**
 * The chat note an agent's Студия job leaves when it ends after the tool call has returned (a video, a slow image, a request the
 * owner approved later). It is a service-job note (`metadata.gora === "service-job"`, so no engine ever takes it for an answer
 * and the owner never sees it as his own message) that also carries `metadata.studio` with what to draw: the media markdown,
 * the model, the cost. The note text is the markdown itself, so a client that does not know the note still shows the picture.
 * One module for the server and the clients.
 */
import { STUDIO_AUDIO_KINDS, STUDIO_KINDS, type StudioAudioKind, type StudioErrorCode, type StudioKind } from "./studio"

export interface StudioAgentNoteFile {
  /** Where the file was saved (absolute path on the machine the agent works on). */
  path: string
  name: string
  mime: string
  /** `![name](gora-asset://id)` for pictures, a file-card link for videos: render it as chat markdown. */
  markdown: string
}

export interface StudioAgentNote {
  generationId: string
  kind: StudioKind
  /** Set when kind is "audio". */
  audioKind?: StudioAudioKind | null
  status: "done" | "failed"
  modelLabel: string
  costUsd: number | null
  costEstimated: boolean
  files: StudioAgentNoteFile[]
  /** All the files' markdown, one per line. */
  markdown: string
  /** A transcript's opening text (at most 1000 characters), for the card; null when there is none. */
  transcriptExcerpt?: string | null
  /** Where the full transcript was saved (absolute path on the machine the agent works on); null when it was not. */
  transcriptPath?: string | null
  /** Why it failed (the renderer shows a localized line for the code). */
  code?: StudioErrorCode | "cap" | "declined" | "expired"
  /** The approval request this job came from, if any. */
  requestId?: string
}

/** `message.metadata.serviceJob.kind` of these notes. */
export const studioAgentNoteKind = (kind: StudioKind): string => `studio.${kind}`

/** The studio payload of a message's metadata; null for any other message. */
export function readStudioAgentNote(metadata: unknown): StudioAgentNote | null {
  const studio = (metadata as { studio?: Record<string, unknown> } | null | undefined)?.studio
  if (!studio || typeof studio !== "object") return null
  if (typeof studio.generationId !== "string" || typeof studio.kind !== "string" || !(STUDIO_KINDS as readonly string[]).includes(studio.kind)) return null
  if (studio.status !== "done" && studio.status !== "failed") return null
  const files = Array.isArray(studio.files)
    ? studio.files.filter((file): file is StudioAgentNoteFile => !!file && typeof file === "object" && typeof (file as StudioAgentNoteFile).markdown === "string" && typeof (file as StudioAgentNoteFile).path === "string")
    : []
  return {
    generationId: studio.generationId,
    kind: studio.kind as StudioKind,
    audioKind: typeof studio.audioKind === "string" && (STUDIO_AUDIO_KINDS as readonly string[]).includes(studio.audioKind) ? (studio.audioKind as StudioAudioKind) : null,
    status: studio.status,
    modelLabel: typeof studio.modelLabel === "string" ? studio.modelLabel : "",
    costUsd: typeof studio.costUsd === "number" ? studio.costUsd : null,
    costEstimated: studio.costEstimated === true,
    files,
    markdown: typeof studio.markdown === "string" ? studio.markdown : files.map((file) => file.markdown).join("\n"),
    transcriptExcerpt: typeof studio.transcriptExcerpt === "string" ? studio.transcriptExcerpt.slice(0, 1000) : null,
    transcriptPath: typeof studio.transcriptPath === "string" ? studio.transcriptPath : null,
    ...(typeof studio.code === "string" ? { code: studio.code as StudioAgentNote["code"] } : {}),
    ...(typeof studio.requestId === "string" ? { requestId: studio.requestId } : {}),
  }
}
