import { useState, type ComponentProps } from "react"
import { useT } from "../../../../../lib/i18n"
import { ChevronDown, Microphone, Plus, Square } from "../../../../../icons/gora"
import { PhoneSheet, PhoneSheetRow } from "../../phone-sheet"
import { AgentModelSelector } from "../../../../agents/components/agent-model-selector"
import { chatProviderStatus } from "../../../../agents/lib/chat-provider"
import { useProviderAvailability } from "../../../../agents/hooks/use-provider-availability"
import { IconSpinner } from "../../../../../components/ui/icons"
import { PhoneModelSheet, providerShortLabel } from "./phone-model-sheet"

type Mode = "agent" | "plan"

/** The round «+» of the phone composer: a sheet with «Прикрепить файл» and, where the chat has one, the Agent / Plan switch. */
export function PhonePlusButton({ onAttach, attachDisabled, mode }: { onAttach: () => void; attachDisabled?: boolean; mode?: { value: Mode; onChange: (mode: Mode) => void } }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="gora-pc-round" aria-label={t("phoneChat.plus.title")} aria-haspopup="dialog" onClick={(e) => { e.stopPropagation(); setOpen(true) }}>
        <Plus size={22} />
      </button>
      {open && (
        <PhoneSheet open onOpenChange={setOpen} title={t("phoneChat.plus.title")}>
          <PhoneSheetRow disabled={attachDisabled} onClick={() => { onAttach(); setOpen(false) }}>{t("phoneChat.plus.attach")}</PhoneSheetRow>
          {mode && (
            <>
              <div className="gora-pm-legend">{t("phoneChat.plus.mode")}</div>
              <div className="gora-seg" role="radiogroup" aria-label={t("phoneChat.plus.mode")}>
                {(["agent", "plan"] as const).map((m) => (
                  <button key={m} type="button" role="radio" aria-checked={mode.value === m} className="gora-seg-item" data-on={mode.value === m || undefined} onClick={() => { mode.onChange(m); setOpen(false) }}>
                    {t(m === "plan" ? "phoneChat.plus.plan" : "phoneChat.plus.agent")}
                  </button>
                ))}
              </div>
            </>
          )}
        </PhoneSheet>
      )}
    </>
  )
}

/** Voice input: tap to start, tap again to stop (red square while recording). Hidden when voice is not available. */
export function PhoneMicButton({ available, recording, transcribing, onStart, onStop }: { available: boolean; recording: boolean; transcribing: boolean; onStart: () => void; onStop: () => void }) {
  const t = useT()
  if (!available) return null
  return (
    <button type="button" className="gora-pc-mic" data-recording={recording || undefined} disabled={transcribing} aria-label={transcribing ? t("phoneChat.mic.busy") : t(recording ? "phoneChat.mic.stop" : "phoneChat.mic.start")}
      onClick={(e) => { e.stopPropagation(); if (recording) onStop(); else onStart() }}>
      {transcribing ? <IconSpinner className="size-5" /> : recording ? <Square size={18} fill="currentColor" /> : <Microphone size={22} />}
    </button>
  )
}

/**
 * The phone's one model control: a pill «Claude · Sonnet ⌄» that opens the model sheet instead of three desktop popovers. It takes the
 * very props of AgentModelSelector. The desktop selector stays mounted invisible (its popover anchors to the pill) and opens from the
 * sheet's «Все модели и настройки», which covers every provider the sheet does not list itself.
 */
export function PhoneAgentModelPicker(props: ComponentProps<typeof AgentModelSelector>) {
  const t = useT()
  const [legacy, setLegacy] = useState(false)
  const availability = useProviderAvailability().data
  const { open, onOpenChange, selectedAgentId, selectedModelLabel, disabled } = props
  const label = providerShortLabel(selectedAgentId, chatProviderStatus(availability, selectedAgentId)?.label)
  return (
    <div className="gora-pc-pillwrap">
      <button type="button" className="gora-pc-pill" disabled={disabled} aria-haspopup="dialog" aria-label={t("phoneChat.model.pick")} onClick={(e) => { e.stopPropagation(); onOpenChange(true) }}>
        <span className="gora-pc-pill-text">{label}{selectedModelLabel ? ` · ${selectedModelLabel}` : ""}</span>
        <ChevronDown size={16} />
      </button>
      <div className="gora-pc-legacy" aria-hidden="true">
        <AgentModelSelector {...props} open={legacy && open} onOpenChange={(next) => { if (!next) setLegacy(false); onOpenChange(next) }} />
      </div>
      {open && !legacy && <PhoneModelSheet props={props} onClose={() => onOpenChange(false)} onAll={() => setLegacy(true)} />}
    </div>
  )
}
