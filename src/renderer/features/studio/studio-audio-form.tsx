import { useId, type ReactNode } from "react"
import { Switch } from "../../components/ui/switch"
import { StudioMusicIcon, StudioSoundIcon, StudioSpeechIcon } from "../../icons/gora/studio-audio"
import { useIntlLocale, useT } from "../../lib/i18n"
import { STUDIO_LIMITS, type StudioAudioKind, type StudioModel } from "../../../shared/studio"
import { ChipGroup, IconSwitch } from "./studio-controls"
import { StudioSelect } from "./studio-select"
import { audioOffer, convertsFormat, languageName, normalizeForm, promptLimit, speechPartCount, voiceGroups, type StudioFormState } from "./studio-model"

/** Speech, music or a sound effect: three icons, only the chosen one names itself. */
export function StudioAudioKindSwitch({ value, onChange }: { value: StudioAudioKind; onChange: (kind: StudioAudioKind) => void }) {
  const t = useT()
  return (
    <IconSwitch
      aria-label={t("studio.audioKind.label")}
      value={value}
      onChange={onChange}
      options={[
        { value: "speech", label: t("studio.audioKind.speech"), icon: <StudioSpeechIcon className="size-4" /> },
        { value: "music", label: t("studio.audioKind.music"), icon: <StudioMusicIcon className="size-4" /> },
        { value: "sfx", label: t("studio.audioKind.sfx"), icon: <StudioSoundIcon className="size-4" /> },
      ]}
    />
  )
}

/** The label and the hint of the prompt field, by what the model makes. */
export function audioPromptCopy(audioKind: StudioAudioKind | null): { label: string; placeholder: string } {
  switch (audioKind) {
    case "music": return { label: "studioAudio.prompt.music", placeholder: "studioAudio.prompt.musicPlaceholder" }
    case "sfx": return { label: "studioAudio.prompt.sfx", placeholder: "studioAudio.prompt.sfxPlaceholder" }
    default: return { label: "studioAudio.prompt.speech", placeholder: "studioAudio.prompt.speechPlaceholder" }
  }
}

/** Under the speech text: how long it is, and into how many requests it will be cut. */
export function SpeechCounter({ model, text }: { model: StudioModel | null; text: string }) {
  const t = useT()
  if (model?.kind !== "audio" || model.audioKind !== "speech") return null
  const length = text.trim().length
  const limit = promptLimit(model)
  const parts = speechPartCount(model, text)
  return (
    <p className={`studio-counter${length > limit ? " is-over" : ""}`} data-studio-counter>
      <span>{t("studioAudio.counter", { count: length, max: limit })}</span>
      {parts > 1 && <span data-studio-parts>{t("studioAudio.parts", { count: parts })}</span>}
    </p>
  )
}

function Field({ name, label, children }: { name: string; label: string; children: ReactNode }) {
  return (
    <div className="studio-field" data-studio-param={name}>
      <div className="studio-label">{label}</div>
      {children}
    </div>
  )
}

/** The parameters a speech, music or sound-effect model offers; each one only when the model offers it. */
export function StudioAudioFields({ model, form, onChange }: { model: StudioModel | null; form: StudioFormState; onChange: (patch: Partial<StudioFormState>) => void }) {
  const t = useT()
  const locale = useIntlLocale()
  const id = useId()
  const offer = audioOffer(model)
  const normal = normalizeForm(model, form)
  if (!model || !offer.audioKind) return null

  const groups = voiceGroups(offer.voices)
  const voiceLabel = (language: string | null) => (language ? languageName(language, locale) : t("studioAudio.voice.rest"))
  return (
    <>
      {offer.voices.length > 0 && (
        <Field name="voice" label={t("studioAudio.voice.label")}>
          <StudioSelect
            label={t("studioAudio.voice.label")}
            value={normal.voice ?? ""}
            onChange={(voice) => onChange({ voice })}
            {...(groups.length > 1
              ? { groups: groups.map((group) => ({ label: voiceLabel(group.language), options: group.voices.map((voice) => ({ value: voice.id, label: voice.label })) })) }
              : { options: offer.voices.map((voice) => ({ value: voice.id, label: voice.label })) })}
          />
        </Field>
      )}

      {offer.languages.length > 1 && (
        <Field name="language" label={t("studioAudio.language.label")}>
          <StudioSelect
            label={t("studioAudio.language.label")}
            value={normal.language ?? ""}
            onChange={(language) => onChange({ language: language || null })}
            options={[{ value: "", label: t("studioAudio.language.byVoice") }, ...offer.languages.map((code) => ({ value: code, label: languageName(code, locale) }))]}
          />
        </Field>
      )}

      {offer.speeds.length > 0 && (
        <ChipGroup name="speed" label={t("studioAudio.speed")} options={offer.speeds} value={normal.speed} onChange={(speed) => onChange({ speed })} format={(value) => `×${value}`} />
      )}

      {offer.instructions && (
        <div className="studio-field" data-studio-param="instructions">
          <label className="studio-label" htmlFor={`${id}-instructions`}>{t("studioAudio.instructions.label")}</label>
          <textarea
            id={`${id}-instructions`}
            className="studio-textarea"
            rows={2}
            value={form.instructions}
            maxLength={STUDIO_LIMITS.instructionsMax}
            placeholder={t(audioKindInstructions(offer.audioKind))}
            onChange={(event) => onChange({ instructions: event.target.value })}
          />
        </div>
      )}

      {offer.instrumental && (
        <label className="studio-toggle" data-studio-param="instrumental">
          <span>{t("studioAudio.instrumental")}</span>
          <Switch checked={normal.instrumental} onCheckedChange={(instrumental) => onChange({ instrumental })} aria-label={t("studioAudio.instrumental")} />
        </label>
      )}

      {offer.lyrics && !normal.instrumental && (
        <div className="studio-field" data-studio-param="lyrics">
          <label className="studio-label" htmlFor={`${id}-lyrics`}>
            {t("studioAudio.lyrics.label")}
            <span className="studio-label-note">{t("studioAudio.optional")}</span>
          </label>
          <textarea
            id={`${id}-lyrics`}
            className="studio-textarea is-tall"
            rows={5}
            value={form.lyrics}
            maxLength={STUDIO_LIMITS.lyricsMax}
            placeholder={t("studioAudio.lyrics.placeholder")}
            onChange={(event) => onChange({ lyrics: event.target.value })}
          />
        </div>
      )}

      {offer.durations.length > 0 && (
        <ChipGroup name="duration" label={t("studio.form.duration")} options={offer.durations} value={normal.duration} onChange={(duration) => onChange({ duration })} format={formatLength(t)} />
      )}

      {offer.formats.length > 1 && (
        <ChipGroup name="format" label={t("studioAudio.format")} options={offer.formats} value={normal.format} onChange={(format) => onChange({ format })} format={(value) => value.toUpperCase()} />
      )}
      {convertsFormat(model, normal.format) && <p className="studio-format-hint" data-studio-format-hint>{t("studioAudio.formatConvert")}</p>}
    </>
  )
}

const audioKindInstructions = (audioKind: StudioAudioKind) => (audioKind === "speech" ? "studioAudio.instructions.speechPlaceholder" : "studioAudio.instructions.placeholder")

/** 15 → «15 сек», 120 → «2 мин». */
const formatLength = (t: ReturnType<typeof useT>) => (seconds: number) =>
  seconds >= 60 && seconds % 60 === 0 ? t("studioAudio.minutes", { count: seconds / 60 }) : t("studio.form.seconds", { count: seconds })
