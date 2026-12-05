import { useEffect, useRef, useState } from "react"
import { useT } from "../../../lib/i18n"
import type { Translate } from "../../../../shared/i18n"
import { trpc } from "../../../lib/trpc"
import { useSettingsFormDirty } from "../../../features/settings/settings-editing"
import { Badge } from "../../ui/badge"
import { Switch } from "../../ui/switch"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select"
import { Textarea } from "../../ui/textarea"

// Brand names are not translated; "auto" and "local" are resolved per language in engineLabel().
const ASR_BRANDS: Record<string, string> = {
  openai: "OpenAI gpt-4o-transcribe", elevenlabs: "ElevenLabs Scribe", deepgram: "Deepgram Nova-3", groq: "Groq Whisper large-v3",
}
const TTS_BRANDS: Record<string, string> = {
  elevenlabs: "ElevenLabs", yandex: "Yandex SpeechKit", openai: "OpenAI gpt-4o-mini-tts",
}
const SERVICE_IDS = ["openai", "elevenlabs", "yandex", "deepgram", "groq", "local"]
const ASR_IDS = ["auto", "openai", "elevenlabs", "deepgram", "groq", "local"]
const TTS_IDS = ["auto", "elevenlabs", "yandex", "openai", "local"]
const engineLabel = (t: Translate, kind: "asr" | "tts", id: string): string =>
  id === "auto" ? t("settingsGeneral.voiceTab.engineAuto") : id === "local" ? t(`settingsGeneral.voiceTab.${kind}Local`) : (kind === "asr" ? ASR_BRANDS : TTS_BRANDS)[id] ?? id
const KEY_LABELS: Array<{ id: "openai" | "elevenlabs" | "yandex" | "deepgram" | "groq" | "yandexFolderId"; label?: string; labelKey?: string; placeholder: string }> = [
  { id: "openai", label: "OpenAI", placeholder: "sk-…" },
  { id: "elevenlabs", label: "ElevenLabs", placeholder: "xi-api-key" },
  { id: "yandex", labelKey: "settingsGeneral.voiceTab.keyYandex", placeholder: "AQVN…" },
  { id: "yandexFolderId", labelKey: "settingsGeneral.voiceTab.keyYandexFolder", placeholder: "b1g…" },
  { id: "deepgram", label: "Deepgram", placeholder: "Token" },
  { id: "groq", label: "Groq", placeholder: "gsk_…" },
]

/** Settings → Голос: engines, voice, speed, test, vocabulary and keys (profile-wide, on the server). */
export function AgentsVoiceTab({ embedded = false }: { embedded?: boolean }) {
  const t = useT()
  const utils = trpc.useUtils()
  const view = trpc.voice.settings.useQuery()
  const update = trpc.voice.updateSettings.useMutation({ onSuccess: (data) => utils.voice.settings.setData(undefined, data) })
  const setKey = trpc.voice.setKey.useMutation({ onSuccess: (data) => utils.voice.settings.setData(undefined, data) })
  const preview = trpc.voice.preview.useMutation()
  const replaceVocabulary = trpc.voice.vocabulary.replace.useMutation({ onSuccess: () => utils.voice.settings.invalidate() })
  const [dictionary, setDictionary] = useState("")
  const [dictionaryDirty, setDictionaryDirty] = useState(false)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [localUrl, setLocalUrl] = useState("")
  const [instructions, setInstructions] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [previewInfo, setPreviewInfo] = useState<string | null>(null)
  const [manualEngines, setManualEngines] = useState<boolean | null>(null)
  const [keyService, setKeyService] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const data = view.data
  const settings = data?.settings

  useEffect(() => {
    if (!settings) return
    if (!dictionaryDirty) setDictionary((data?.dictionary ?? []).join("\n"))
    setLocalUrl(settings.localUrl ?? "")
    setInstructions(settings.ttsInstructions ?? "")
  }, [settings, data?.dictionary, dictionaryDirty])
  useSettingsFormDirty("ai-voice-dictionary", dictionaryDirty)
  useSettingsFormDirty("ai-voice-keys", Object.values(keyDrafts).some((v) => v.trim()))

  const run = async (action: () => Promise<unknown>) => {
    setError(null)
    try { await action() } catch (reason) { setError(reason instanceof Error ? reason.message : t("settingsGeneral.voiceTab.saveFailed")) }
  }
  const patch = (value: Parameters<typeof update.mutateAsync>[0]) => run(() => update.mutateAsync(value))

  if (view.isLoading) return <p className="text-meta text-muted-foreground">{t("common.loading")}</p>
  if (!data || !settings) return <p role="alert" className="text-meta text-destructive">{t("settingsGeneral.voiceTab.loadFailed")} {view.error?.message}</p>

  const ttsEngineForVoices = settings.ttsEngine === "auto" ? data.activeTts : settings.ttsEngine
  const voices = ttsEngineForVoices ? data.voices[ttsEngineForVoices] : []
  const currentVoice = settings.voice ?? (ttsEngineForVoices ? data.defaultVoices[ttsEngineForVoices] : "")
  const configured = (engine: string, list: Array<{ engine: string; configured: boolean }>) => list.find((e) => e.engine === engine)?.configured

  const test = () => run(async () => {
    setPreviewInfo(null)
    const result = await preview.mutateAsync({})
    const audio = audioRef.current ?? new Audio()
    audioRef.current = audio
    audio.src = `data:${result.contentType};base64,${result.audio}`
    await audio.play().catch(() => {})
    setPreviewInfo(t("settingsGeneral.voiceTab.previewInfo", { engine: engineLabel(t, "tts", result.engine), voice: result.voice, first: result.firstChunkMs ?? "—", total: result.totalMs }) + (result.cached ? t("settingsGeneral.voiceTab.previewCached") : ""))
  })

  const saveDictionary = () => run(async () => {
    const terms = dictionary.split(/[\n,;]/).map((term) => term.trim()).filter(Boolean).slice(0, 500)
    await replaceVocabulary.mutateAsync({ terms })
    setDictionaryDirty(false)
  })

  const busy = update.isPending || setKey.isPending
  const manual = manualEngines ?? !(settings.asrEngine === "auto" && settings.ttsEngine === "auto")
  // The key field of the service in use; with automatic engines, the first service that still has no key.
  const inUse = [settings.asrEngine === "auto" ? data.activeAsr : settings.asrEngine, settings.ttsEngine === "auto" ? data.activeTts : settings.ttsEngine].find((id) => id && SERVICE_IDS.includes(id))
  const service = keyService ?? inUse ?? SERVICE_IDS.find((id) => id !== "local" && !data.keys[id as keyof typeof data.keys]) ?? "openai"
  const serviceLabel = (id: string) => id === "local" ? t("settingsGeneral.voiceTab.localServerShort") : id === "yandex" ? "Yandex SpeechKit" : KEY_LABELS.find((k) => k.id === id)?.label ?? id

  return <div className={embedded ? "settings-voice space-y-6 min-w-0" : "settings-voice space-y-6 min-w-0 p-6"} aria-label={t("settingsGeneral.voiceTab.ariaVoice")}>
    <section className="space-y-3" aria-label={t("settingsGeneral.voiceTab.ariaRecognition")} data-settings-section="voice-recognition">
      <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsGeneral.voiceTab.recognition")}</h3><p className="text-meta text-muted-foreground">{t("settingsGeneral.voiceTab.recognitionDescription")}</p></div>
      <div className="settings-card">
      <label className="flex items-center justify-between gap-3 text-caption">
        <span className="space-y-0.5"><span className="block">{t("settingsGeneral.voiceTab.engineAutoLabel")}</span><span className="block text-meta text-muted-foreground">{t("settingsGeneral.voiceTab.engineAutoHint")}</span></span>
        <Switch aria-label={t("settingsGeneral.voiceTab.engineAutoLabel")} checked={!manual} disabled={busy} onCheckedChange={(on) => { setManualEngines(!on); if (on) void patch({ asrEngine: "auto", ttsEngine: "auto", voice: null }) }} />
      </label>
      {manual && (
      <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.engine")}
        <Select value={settings.asrEngine} onValueChange={(value) => void patch({ asrEngine: value as typeof settings.asrEngine })} disabled={busy}>
          <SelectTrigger aria-label={t("settingsGeneral.voiceTab.asrEngineAria")}><SelectValue /></SelectTrigger>
          <SelectContent>{ASR_IDS.map((id) => <SelectItem key={id} value={id} disabled={id !== "auto" && !configured(id, data.asr)}>{engineLabel(t, "asr", id)}{id !== "auto" && !configured(id, data.asr) ? t("settingsGeneral.voiceTab.noKeySuffix") : ""}</SelectItem>)}</SelectContent>
        </Select>
      </label>
      )}
      <p className="text-meta text-muted-foreground">{t("settingsGeneral.voiceTab.currentlyUsed", { engine: data.activeAsr ? engineLabel(t, "asr", data.activeAsr) : t("settingsGeneral.voiceTab.notConfigured") })}</p>
      </div>
    </section>

    <section className="space-y-3" aria-label={t("settingsGeneral.voiceTab.synthesis")} data-settings-section="voice-synthesis">
      <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsGeneral.voiceTab.synthesis")}</h3><p className="text-meta text-muted-foreground">{t("settingsGeneral.voiceTab.synthesisDescription")}</p></div>
      <div className="settings-card">
      {manual && (
      <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.engine")}
        <Select value={settings.ttsEngine} onValueChange={(value) => void patch({ ttsEngine: value as typeof settings.ttsEngine, voice: null })} disabled={busy}>
          <SelectTrigger aria-label={t("settingsGeneral.voiceTab.ttsEngineAria")}><SelectValue /></SelectTrigger>
          <SelectContent>{TTS_IDS.map((id) => <SelectItem key={id} value={id} disabled={id !== "auto" && !configured(id, data.tts)}>{engineLabel(t, "tts", id)}{id !== "auto" && !configured(id, data.tts) ? t("settingsGeneral.voiceTab.noKeySuffix") : ""}</SelectItem>)}</SelectContent>
        </Select>
      </label>
      )}
      {voices.length > 0 && <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.voice")}
        <Select value={voices.some((v) => v.id === currentVoice) ? currentVoice : voices[0]!.id} onValueChange={(value) => void patch({ voice: value })} disabled={busy}>
          <SelectTrigger aria-label={t("settingsGeneral.voiceTab.voice")}><SelectValue /></SelectTrigger>
          <SelectContent>{voices.map((v) => <SelectItem key={v.id} value={v.id}>{v.label}</SelectItem>)}</SelectContent>
        </Select>
      </label>}
      {ttsEngineForVoices === "elevenlabs" && <>
        <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.customVoiceId")}
          <Input defaultValue={voices.some((v) => v.id === currentVoice) ? "" : currentVoice ?? ""} placeholder={t("settingsGeneral.voiceTab.customVoiceIdPlaceholder")} onBlur={(e) => { const v = e.target.value.trim(); if (v) void patch({ voice: v }) }} spellCheck={false} />
        </label>
        <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.model")}
          <Select value={settings.elevenLabsModel} onValueChange={(value) => void patch({ elevenLabsModel: value as typeof settings.elevenLabsModel })}>
            <SelectTrigger aria-label={t("settingsGeneral.voiceTab.elevenModelAria")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="eleven_flash_v2_5">{t("settingsGeneral.voiceTab.modelFlash")}</SelectItem>
              <SelectItem value="eleven_turbo_v2_5">Turbo v2.5</SelectItem>
              <SelectItem value="eleven_multilingual_v2">{t("settingsGeneral.voiceTab.modelMultilingual")}</SelectItem>
            </SelectContent>
          </Select>
        </label>
      </>}
      {ttsEngineForVoices === "openai" && <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.instructions")}
        <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} onBlur={() => void patch({ ttsInstructions: instructions.trim() || null })} rows={2} placeholder={t("settingsGeneral.voiceTab.instructionsPlaceholder")} />
      </label>}
      <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.speed", { speed: settings.speed.toFixed(2) })}
        <input type="range" min={0.7} max={1.5} step={0.05} defaultValue={settings.speed} onMouseUp={(e) => void patch({ speed: Number((e.target as HTMLInputElement).value) })} onKeyUp={(e) => void patch({ speed: Number((e.target as HTMLInputElement).value) })} className="w-full" aria-label={t("settingsGeneral.voiceTab.speedAria")} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" disabled={!data.activeTts || preview.isPending} onClick={() => void test()}>{preview.isPending ? t("settingsGeneral.voiceTab.synthesizing") : t("settingsGeneral.voiceTab.testVoice")}</Button>
        {previewInfo && <span role="status" className="text-meta text-muted-foreground">{previewInfo}</span>}
      </div>
      </div>
    </section>

    <section className="space-y-3" aria-label={t("settingsGeneral.voiceTab.dictionary")} data-settings-section="voice-dictionary">
      <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsGeneral.voiceTab.dictionary")}</h3><p className="text-meta text-muted-foreground">{t("settingsGeneral.voiceTab.dictionaryDescription")}</p></div>
      <div className="settings-card">
      <Textarea value={dictionary} onChange={(e) => { setDictionary(e.target.value); setDictionaryDirty(true) }} rows={6} placeholder={t("settingsGeneral.voiceTab.dictionaryPlaceholder")} aria-label={t("settingsGeneral.voiceTab.dictionary")} spellCheck={false} />
      <div className="flex gap-2"><Button size="sm" variant="secondary" disabled={!dictionaryDirty || busy} onClick={() => void saveDictionary()}>{t("settingsGeneral.voiceTab.saveDictionary")}</Button><span className="text-meta text-muted-foreground self-center">{t("settingsGeneral.voiceTab.words", { count: data.dictionary.length })}</span></div>
      </div>
    </section>

    <section className="space-y-3" aria-label={t("settingsGeneral.voiceTab.keysAria")} data-settings-section="voice-keys">
      <div className="settings-form-intro"><h3 className="text-caption font-medium">{t("settingsGeneral.voiceTab.keys")}</h3><p className="text-meta text-muted-foreground">{t("settingsGeneral.voiceTab.keysDescription")}</p></div>
      <div className="settings-card">
      <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.keyService")}
        <Select value={service} onValueChange={setKeyService}>
          <SelectTrigger aria-label={t("settingsGeneral.voiceTab.keyService")}><SelectValue /></SelectTrigger>
          <SelectContent>
            {SERVICE_IDS.map((id) => <SelectItem key={id} value={id}>{serviceLabel(id)}{id === "local" ? (settings.localUrl ? ` · ${t("settingsGeneral.voiceTab.keySet")}` : "") : data.keys[id as keyof typeof data.keys] ? ` · ${t("settingsGeneral.voiceTab.keySet")}` : ""}</SelectItem>)}
          </SelectContent>
        </Select>
      </label>
      {service !== "local" && KEY_LABELS.filter(({ id }) => id === service || (service === "yandex" && id === "yandexFolderId")).map(({ id, label: brand, labelKey, placeholder }) => <div key={id} className="flex flex-wrap items-end gap-2">
        <label className="block min-w-[16rem] flex-1 space-y-2 text-caption">{labelKey ? t(labelKey) : brand} {data.keys[id] && <Badge variant="secondary">{t("settingsGeneral.voiceTab.keySet")}</Badge>}
          <Input type="password" value={keyDrafts[id] ?? ""} onChange={(e) => setKeyDrafts((d) => ({ ...d, [id]: e.target.value }))} placeholder={data.keys[id] ? t("settingsGeneral.voiceTab.keepEmpty") : placeholder} autoComplete="new-password" spellCheck={false} />
        </label>
        <Button size="sm" variant="secondary" disabled={!keyDrafts[id]?.trim() || busy} onClick={() => void run(async () => { await setKey.mutateAsync({ provider: id, value: keyDrafts[id]!.trim() }); setKeyDrafts((d) => ({ ...d, [id]: "" })) })}>{t("common.save")}</Button>
        {data.keys[id] && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => setKey.mutateAsync({ provider: id, value: "" }))}>{t("common.delete")}</Button>}
      </div>)}
      {service === "local" && <label className="block space-y-2 text-caption">{t("settingsGeneral.voiceTab.localServer")}
        <div className="flex gap-2"><Input value={localUrl} onChange={(e) => setLocalUrl(e.target.value)} placeholder="http://127.0.0.1:8000" spellCheck={false} /><Button size="sm" variant="secondary" disabled={busy || localUrl.trim() === (settings.localUrl ?? "")} onClick={() => void patch({ localUrl: localUrl.trim() || null })}>{t("common.save")}</Button></div>
      </label>}
      </div>
    </section>
    {error && <p role="alert" className="break-words text-meta text-destructive">{error}</p>}
  </div>
}
