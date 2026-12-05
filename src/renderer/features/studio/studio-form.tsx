import { useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type Ref } from "react"
import { STUDIO_LIMITS } from "../../../shared/studio"
import { Plus, RefreshCw, X } from "../../icons/gora"
import { Switch } from "../../components/ui/switch"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { type StudioCatalog, type StudioKind, type StudioModel } from "../../../shared/studio"
import { ChipGroup } from "./studio-controls"
import { StudioModelPicker } from "./studio-model-picker"
import { audioPromptCopy, SpeechCounter, StudioAudioFields, StudioAudioKindSwitch } from "./studio-audio-form"
import { StudioTranscribeFields } from "./studio-transcribe-form"
import type { AudioUploadControl } from "./studio-audio-upload"
import { estimateLabel, generateBlocker, priceNote, isStudioInputMime, normalizeForm, promptLimit, STUDIO_INPUT_MIMES, studioAssetUrl, studioOffer, type StudioEngineStates, type StudioFormState } from "./studio-model"

export interface StudioFormProps {
  kind: StudioKind
  models: readonly StudioModel[]
  catalogErrors?: StudioCatalog["errors"]
  catalogLoading?: boolean
  /** The catalog request itself failed: there is no list to pick from. */
  catalogFailed?: boolean
  onRefreshCatalog?: () => void
  refreshingCatalog?: boolean
  model: StudioModel | null
  form: StudioFormState
  onPickModel: (model: StudioModel) => void
  onChange: (patch: Partial<StudioFormState>) => void
  /** Pictures the owner dropped, pasted or picked; the page uploads them and adds their ids to form.refs. */
  onAddFiles: (files: File[]) => void
  /** How many reference pictures are still uploading. */
  uploading?: number
  /** A reference picture whose file is gone (its generation was deleted): the page drops it from the form. */
  onRefMissing?: (assetId: string) => void
  onGenerate: () => void
  generating?: boolean
  promptRef?: Ref<HTMLTextAreaElement>
  /** Transcript: the recording's upload (progress, cancel); the page owns it so it outlives the form. */
  audioUpload?: AudioUploadControl
  /** The engine behind each local provider, for the model list. */
  engineStates?: StudioEngineStates
  /** Names of custom providers, for the model list. */
  providerLabels?: Readonly<Record<string, string>>
  /** Opens Connections → Локальные модели. */
  onOpenEngines?: () => void
  /** Opens Connections (the cloud services first). */
  onOpenConnections?: () => void
}

const IDLE_UPLOAD: AudioUploadControl = { state: { phase: "idle" }, busy: false, start: () => {}, cancel: () => {}, dismiss: () => {} }

const imageFiles = (list: FileList | File[] | null | undefined): File[] => Array.from(list ?? []).filter((file) => isStudioInputMime(file.type))

/** The left panel: model, prompt, reference pictures, the parameters the model offers, and the one button. */
export function StudioForm(props: StudioFormProps) {
  const { kind, model, form, onChange, onAddFiles, onGenerate, uploading = 0, generating = false } = props
  const t = useT()
  const offer = studioOffer(model)
  const normal = normalizeForm(model, form)
  const blocker = generateBlocker(model, form)
  const estimate = estimateLabel(model, form)
  const price = priceNote(model, form, t)
  const modelLabelId = useId()
  const audioUpload = props.audioUpload ?? IDLE_UPLOAD
  const busy = generating || uploading > 0 || audioUpload.busy
  const canGenerate = blocker === null && !busy
  /** Nothing to make this with, and the catalog is not just still loading or failed: the button goes, a way to the services stays. */
  const noModelKind = kind === "audio" ? (model?.audioKind ?? form.audioKind ?? "speech") : kind
  const noModels = blocker === "no-model" && !props.catalogLoading && !props.catalogFailed && !(props.catalogErrors?.length)

  const localPrompt = useRef<HTMLTextAreaElement | null>(null)
  const setPromptRef = (node: HTMLTextAreaElement | null) => {
    localPrompt.current = node
    const outer = props.promptRef
    if (typeof outer === "function") outer(node)
    else if (outer) (outer as { current: HTMLTextAreaElement | null }).current = node
  }
  // The prompt grows with its text, up to a third of a tall window.
  useLayoutEffect(() => {
    const node = localPrompt.current
    if (!node) return
    node.style.height = "auto"
    node.style.height = `${Math.min(Math.max(node.scrollHeight, 96), 320)}px`
  }, [form.prompt])

  const fileInput = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const room = Math.max(0, offer.maxImages - normal.refs.length - uploading)
  const takesImages = offer.images !== "none"
  const add = (files: File[]) => { if (takesImages && files.length > 0 && room > 0) onAddFiles(files.slice(0, room)) }

  const onPaste = (event: ClipboardEvent) => {
    const files = imageFiles(event.clipboardData?.files)
    if (!takesImages || files.length === 0) return
    event.preventDefault()
    add(files)
  }
  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragOver(false)
    add(imageFiles(event.dataTransfer?.files))
  }
  useEffect(() => { if (!takesImages) setDragOver(false) }, [takesImages])

  const hint =
    blocker === "needs-image" ? t("studio.form.blocker.needsImage")
    : blocker === "needs-audio" ? (audioUpload.busy ? null : t("studioAudio.blocker.needsAudio"))
    : blocker === "input-too-long" ? t("studioAudio.blocker.inputTooLong", { hours: Math.round(STUDIO_LIMITS.inputMediaSecondsMax / 3600) })
    : blocker === "prompt-too-long" ? t("studio.form.blocker.promptTooLong", { max: promptLimit(model) })
    : blocker === "no-model" && noModels ? t("studio.form.blocker.noModel", { kind: t(`studio.form.noModelFor.${noModelKind}`) })
    : uploading > 0 ? t("studio.form.refsUploading")
    : null
  const sound = kind === "audio"
  const transcript = kind === "transcript"
  const copy = audioPromptCopy(model?.audioKind ?? form.audioKind)
  const limit = promptLimit(model)

  return (
    <form
      className="studio-form"
      data-studio-form={kind}
      onPaste={onPaste}
      onSubmit={(event) => { event.preventDefault(); if (canGenerate) onGenerate() }}
    >
      {sound && (
        <div className="studio-field" data-studio-param="audioKind">
          <StudioAudioKindSwitch value={model?.audioKind ?? form.audioKind} onChange={(audioKind) => onChange({ audioKind })} />
        </div>
      )}

      <div className="studio-field">
        <div className="studio-label" id={modelLabelId}>{t("studio.form.model")}</div>
        <StudioModelPicker
          labelId={modelLabelId}
          failed={props.catalogFailed}
          model={model}
          models={props.models}
          errors={props.catalogErrors}
          loading={props.catalogLoading}
          onRefresh={props.onRefreshCatalog}
          refreshing={props.refreshingCatalog}
          onPick={props.onPickModel}
          engineStates={props.engineStates}
          providerLabels={props.providerLabels}
          onOpenEngines={props.onOpenEngines}
        />
      </div>

      {!transcript && (
        <div className="studio-field">
          <label className="studio-label" htmlFor={`studio-prompt-${kind}`}>{sound ? t(copy.label) : t("studio.form.prompt")}</label>
          <textarea
            id={`studio-prompt-${kind}`}
            ref={setPromptRef}
            className="studio-prompt"
            value={form.prompt}
            maxLength={limit + 200}
            placeholder={sound ? t(copy.placeholder) : t(kind === "video" ? "studio.form.promptPlaceholderVideo" : "studio.form.promptPlaceholderImage")}
            onChange={(event) => onChange({ prompt: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (canGenerate) onGenerate() }
            }}
          />
          {sound && <SpeechCounter model={model} text={form.prompt} />}
        </div>
      )}

      {takesImages && (
        <div className="studio-field" data-studio-param="refs">
          <div className="studio-label">
            {t(offer.images === "required" ? "studio.form.refsRequired" : "studio.form.refs")}
            {offer.maxImages > 1 && <span className="studio-label-note">{t("studio.form.refsMax", { count: offer.maxImages })}</span>}
          </div>
          <div
            className={cn("studio-refs", dragOver && "is-over")}
            onDragOver={(event) => { event.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            {normal.refs.map((assetId, index) => (
              <div key={assetId} className="studio-ref" data-studio-ref={assetId}>
                <img src={studioAssetUrl(assetId)} alt={t("studio.form.refAlt", { n: index + 1 })} draggable={false} onError={() => props.onRefMissing?.(assetId)} />
                <button
                  type="button"
                  className="studio-ref-remove"
                  aria-label={t("studio.form.refRemove", { n: index + 1 })}
                  title={t("studio.form.refRemove", { n: index + 1 })}
                  onClick={() => onChange({ refs: form.refs.filter((id) => id !== assetId) })}
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
            {Array.from({ length: uploading }, (_unused, index) => (
              <div key={`uploading-${index}`} className="studio-ref is-loading" role="img" aria-label={t("studio.form.refUploading")} data-studio-ref-uploading>
                <RefreshCw className="size-3.5 studio-spin" />
              </div>
            ))}
            {room > 0 && (
              <button type="button" className="studio-ref-add" onClick={() => fileInput.current?.click()} data-studio-ref-add>
                <Plus className="size-4 shrink-0" />
                {normal.refs.length + uploading === 0 && <span>{t("studio.form.refsDrop")}</span>}
              </button>
            )}
            <input
              ref={fileInput}
              type="file"
              hidden
              multiple={offer.maxImages > 1}
              accept={STUDIO_INPUT_MIMES.join(",")}
              onChange={(event) => { add(imageFiles(event.target.files)); event.target.value = "" }}
            />
          </div>
        </div>
      )}

      {offer.aspectRatios.length > 0 && (
        <ChipGroup name="aspectRatio" label={t("studio.form.aspectRatio")} options={offer.aspectRatios} value={normal.aspectRatio} onChange={(aspectRatio) => onChange({ aspectRatio })} />
      )}
      {offer.resolutions.length > 0 && (
        <ChipGroup name="resolution" label={t("studio.form.resolution")} options={offer.resolutions} value={normal.resolution} onChange={(resolution) => onChange({ resolution })} />
      )}
      {offer.durations.length > 0 && (
        <ChipGroup name="duration" label={t("studio.form.duration")} options={offer.durations} value={normal.duration} onChange={(duration) => onChange({ duration })} format={(seconds) => t("studio.form.seconds", { count: seconds })} />
      )}
      {offer.maxCount > 1 && (
        <ChipGroup name="count" label={t("studio.form.count")} options={Array.from({ length: offer.maxCount }, (_unused, index) => index + 1)} value={normal.count} onChange={(count) => onChange({ count })} />
      )}
      {offer.audio && (
        <label className="studio-toggle" data-studio-param="audio">
          <span>{t("studio.form.audio")}</span>
          <Switch checked={normal.audio} onCheckedChange={(audio) => onChange({ audio })} aria-label={t("studio.form.audio")} />
        </label>
      )}

      {sound && <StudioAudioFields model={model} form={form} onChange={onChange} />}
      {transcript && <StudioTranscribeFields model={model} form={form} onChange={onChange} upload={audioUpload} />}

      <div className="studio-submit">
        {!noModels && (
          <button type="submit" className="studio-primary" disabled={!canGenerate} data-studio-generate>
            <span>{generating ? t("studio.form.generating") : t(transcript ? "studioAudio.transcribe.submit" : "studio.form.generate")}</span>
            {estimate && <span className="studio-primary-estimate" data-studio-estimate>{estimate}</span>}
          </button>
        )}
        {hint && <p className="studio-submit-hint" data-studio-blocker={blocker ?? undefined}>{hint}</p>}
        {noModels && props.onOpenConnections && <button type="button" className="studio-link self-start" onClick={props.onOpenConnections} data-studio-open-connections>{t("studio.form.openConnections")}</button>}
        {price && <p className="studio-submit-hint" data-studio-price-note>{price}</p>}
      </div>
    </form>
  )
}
