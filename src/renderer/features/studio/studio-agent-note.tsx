"use client"

import { memo } from "react"
import { AlertCircle } from "../../icons/gora"
import { useT } from "../../lib/i18n"
import { assetIdFromHref } from "../../../shared/chat-files"
import type { StudioAgentNote, StudioAgentNoteFile } from "../../../shared/studio-agent-note"
import { ChatFileCard, ChatImageGallery, PathChip } from "../agents/ui/chat-file-card"
import { errorKey, formatUsd, studioAssetUrl } from "./studio-model"
import { StudioAudioPlayer } from "./studio-audio-player"
import "./studio.css"

/** The asset behind a file's chat markdown: `![name](gora-asset://id)` or `[name](gora-asset://id)`. */
const assetIdOf = (file: StudioAgentNoteFile): string | null => assetIdFromHref(/\]\(([^)\s]+)\)/.exec(file.markdown)?.[1])

/** Why the job gave nothing: the Студия error texts, plus the three answers only an agent's job can end with. */
const REASON_KEYS: Record<string, string> = { cap: "studio.note.cap", declined: "studio.request.declined", expired: "studio.request.expired" }

/**
 * The result of an agent's Студия job in the message flow (a note of Gora with `metadata.studio`): the pictures or the
 * video player themselves, then one muted line «Студия · модель · $сумма» with where the files were saved. A failed job
 * is one short line with the reason instead of the media. Never a folded row: the owner paid for this and looks at it.
 */
export const StudioAgentNoteRow = memo(function StudioAgentNoteRow({ note, chatId }: { note: StudioAgentNote; chatId: string }) {
  const t = useT()
  const failed = note.status === "failed"
  const files = failed ? [] : note.files
  const media = files.map((file) => ({ file, assetId: assetIdOf(file) })).filter((entry): entry is { file: StudioAgentNoteFile; assetId: string } => !!entry.assetId)
  const images = media.filter((entry) => entry.file.mime.startsWith("image/"))
  const sounds = media.filter((entry) => entry.file.mime.startsWith("audio/"))
  const others = media.filter((entry) => !entry.file.mime.startsWith("image/") && !entry.file.mime.startsWith("audio/"))
  // A transcript's opening lines, and the file with all of it when the agent saved one.
  const excerpt = failed ? null : note.transcriptExcerpt?.trim() || null
  const transcriptPath = failed || !note.transcriptPath || files.some((file) => file.path === note.transcriptPath) ? null : note.transcriptPath
  const sum = note.costUsd !== null && note.costUsd > 0 ? `${note.costEstimated ? "≈ " : ""}${formatUsd(note.costUsd)}` : null
  // A failed job states a sum only when the provider charged one.
  const lead = failed ? t("studio.title") : note.kind === "audio" ? t("studio.note.titleAudio") : note.kind === "transcript" ? t("studio.note.titleTranscript") : t("studio.title")
  const facts = [lead, note.modelLabel, sum && (failed ? t("studio.request.charged", { sum }) : sum)].filter(Boolean).join(" · ")
  return (
    <div className="studio-note" data-studio-note data-note-kind={note.kind} data-note-status={note.status}>
      {failed && (
        <p className="studio-note-failed" role="alert">
          <AlertCircle className="size-3.5" />
          <span>{t("studio.request.failed", { reason: t(REASON_KEYS[note.code ?? ""] ?? errorKey(note.code ?? "internal")) })}</span>
        </p>
      )}
      {images.length > 0 && <ChatImageGallery items={images.map(({ file, assetId }) => ({ src: studioAssetUrl(assetId), alt: file.name }))} />}
      {sounds.map(({ file, assetId }) => <StudioAudioPlayer key={assetId} assetId={assetId} label={file.name} />)}
      {excerpt && <p className="studio-note-excerpt" data-studio-note-excerpt>{excerpt}</p>}
      {others.map(({ file, assetId }) => <ChatFileCard key={assetId} assetId={assetId} label={file.name} />)}
      <p className="studio-note-line">
        <span className="studio-note-facts" data-studio-note-facts>{facts}</span>
        {files.map((file) => <PathChip key={file.path} path={file.path} chatId={chatId} />)}
        {transcriptPath && <PathChip path={transcriptPath} chatId={chatId} />}
      </p>
    </div>
  )
})
