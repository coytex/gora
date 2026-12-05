import { useId, useRef, useState, type DragEvent } from "react"
import { Plus, RefreshCw, X } from "../../icons/gora"
import { StudioTranscriptIcon } from "../../icons/gora/studio-audio"
import { Switch } from "../../components/ui/switch"
import { useIntlLocale, useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { STUDIO_AUDIO_INPUT_MIMES, STUDIO_LIMITS, type StudioModel } from "../../../shared/studio"
import { StudioAudioPlayer } from "./studio-audio-player"
import { ChipGroup } from "./studio-controls"
import { formatClock, languageName, normalizeForm, TIMESTAMP_KEYS, transcribeOffer, type StudioFormState } from "./studio-model"
import { AUDIO_UPLOAD_BYTES_MAX, type AudioUploadControl, type AudioUploadFailure } from "./studio-audio-upload"
import { StudioSelect } from "./studio-select"

const ACCEPT = [...STUDIO_AUDIO_INPUT_MIMES, ".m4a", ".flac", ".opus", ".mp3", ".wav", ".ogg", ".mp4", ".mov", ".webm"].join(",")
const UPLOAD_ERROR_KEY: Record<AudioUploadFailure, string> = {
  "wrong-type": "studioAudio.upload.wrongType",
  "too-large": "studioAudio.upload.tooLarge",
  "no-path": "studioAudio.upload.noPath",
  unavailable: "studioAudio.upload.unavailable",
  failed: "studioAudio.upload.failed",
}

/** «Текст из аудио»: the recording (a drop zone with progress), and what the model offers for reading it. */
export function StudioTranscribeFields({ model, form, onChange, upload }: {
  model: StudioModel | null
  form: StudioFormState
  onChange: (patch: Partial<StudioFormState>) => void
  upload: AudioUploadControl
}) {
  const t = useT()
  const locale = useIntlLocale()
  const id = useId()
  const offer = transcribeOffer(model)
  const normal = normalizeForm(model, form)
  const fileInput = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const input = normal.inputAudio
  const { state } = upload

  const uploadError = state.phase === "error" ? (
    <p className="studio-audio-error" role="alert" data-studio-upload-error={state.reason}>
      <span>{[state.name, t(UPLOAD_ERROR_KEY[state.reason], { max: Math.round(AUDIO_UPLOAD_BYTES_MAX / 1024 / 1024) }), state.detail].filter(Boolean).join(". ")}</span>
    </p>
  ) : null

  const pick = (files: FileList | File[] | null | undefined) => {
    const file = Array.from(files ?? [])[0]
    if (file && !upload.busy) { upload.dismiss(); upload.start(file) }
  }
  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragOver(false)
    pick(event.dataTransfer?.files)
  }
  const megabytes = input && input.bytes > 0 ? t("studioAudio.megabytes", { n: (input.bytes / 1024 / 1024).toFixed(1) }) : null
  const details = input ? [formatClock(input.durationSec), megabytes, input.hasVideo ? t("studioAudio.upload.fromVideo") : null].filter(Boolean).join(" · ") : ""

  return (
    <>
      <div className="studio-field" data-studio-param="recording">
        <div className="studio-label">
          {t("studioAudio.upload.label")}
          <span className="studio-label-note">{t("studioAudio.upload.max", { max: Math.round(AUDIO_UPLOAD_BYTES_MAX / 1024 / 1024) })}</span>
        </div>

        {state.phase === "uploading" || state.phase === "registering" ? (
          <div className="studio-audio-drop is-busy" data-studio-upload={state.phase}>
            <RefreshCw className="size-4 shrink-0 studio-spin" />
            <div className="studio-audio-drop-main">
              <span className="studio-audio-drop-name">{state.name}</span>
              <span className="studio-audio-drop-note">{state.phase === "registering" ? t("studioAudio.upload.checking") : t("studioAudio.upload.sending")}</span>
              <span
                className={cn("studio-progress", state.phase === "uploading" && state.progress === null && "is-indeterminate")}
                role="progressbar"
                aria-label={t("studioAudio.upload.sending")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={state.phase === "uploading" && state.progress !== null ? Math.round(state.progress * 100) : undefined}
              >
                <span style={{ width: state.phase === "uploading" && state.progress !== null ? `${Math.round(state.progress * 100)}%` : state.phase === "registering" ? "100%" : undefined }} />
              </span>
            </div>
            <button type="button" className="studio-icon-btn is-small" onClick={upload.cancel} aria-label={t("studioAudio.upload.cancel")} title={t("studioAudio.upload.cancel")} data-studio-upload-cancel>
              <X className="size-3.5" />
            </button>
          </div>
        ) : input ? (
          <div className="studio-audio-file" data-studio-recording={input.assetId}>
            <div className="studio-audio-file-head">
              <StudioTranscriptIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="studio-audio-drop-name">{details || t("studioAudio.upload.ready")}</span>
              <button type="button" className="studio-link" onClick={() => fileInput.current?.click()}>{t("studioAudio.upload.replace")}</button>
              <button type="button" className="studio-icon-btn is-small" onClick={() => { upload.dismiss(); onChange({ inputAudio: null }) }} aria-label={t("studioAudio.upload.remove")} title={t("studioAudio.upload.remove")} data-studio-recording-remove>
                <X className="size-3.5" />
              </button>
            </div>
            <StudioAudioPlayer assetId={input.assetId} durationSec={input.durationSec} label={t("studioAudio.upload.preview")} />
            {state.phase === "error" && uploadError}
          </div>
        ) : (
          <div
            className={cn("studio-audio-drop", dragOver && "is-over", state.phase === "error" && "is-error")}
            onDragOver={(event) => { event.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            <button type="button" className="studio-audio-drop-pick" onClick={() => fileInput.current?.click()} data-studio-recording-add>
              <Plus className="size-4 shrink-0" />
              <span>{t("studioAudio.upload.drop")}</span>
            </button>
            {state.phase === "error" && uploadError}
          </div>
        )}
        <input ref={fileInput} type="file" hidden accept={ACCEPT} onChange={(event) => { pick(event.target.files); event.target.value = "" }} />
      </div>

      {offer.languages.length > 0 && (
        <div className="studio-field" data-studio-param="language">
          <label className="studio-label" htmlFor={`${id}-language`}>{t("studioAudio.language.label")}</label>
          <StudioSelect
            id={`${id}-language`}
            label={t("studioAudio.language.label")}
            value={normal.language ?? ""}
            onChange={(language) => onChange({ language: language || null })}
            options={[{ value: "", label: t("studioAudio.language.auto") }, ...offer.languages.map((code) => ({ value: code, label: languageName(code, locale) }))]}
          />
        </div>
      )}

      {offer.timestamps.length > 0 && (
        <ChipGroup name="timestamps" label={t("studioAudio.timestamps.label")} options={offer.timestamps} value={normal.timestamps} onChange={(timestamps) => onChange({ timestamps })} format={(value) => t(TIMESTAMP_KEYS[value])} />
      )}

      {offer.diarize && (
        <label className="studio-toggle" data-studio-param="diarize">
          <span>{t("studioAudio.diarize")}</span>
          <Switch checked={normal.diarize} onCheckedChange={(diarize) => onChange({ diarize })} aria-label={t("studioAudio.diarize")} />
        </label>
      )}

      <div className="studio-field" data-studio-param="context">
        <label className="studio-label" htmlFor={`${id}-context`}>
          {t("studioAudio.context.label")}
          <span className="studio-label-note">{t("studioAudio.optional")}</span>
        </label>
        <textarea
          id={`${id}-context`}
          className="studio-textarea"
          rows={2}
          value={form.prompt}
          maxLength={STUDIO_LIMITS.transcriptPromptMax + 100}
          placeholder={t("studioAudio.context.placeholder")}
          onChange={(event) => onChange({ prompt: event.target.value })}
        />
      </div>
    </>
  )
}
