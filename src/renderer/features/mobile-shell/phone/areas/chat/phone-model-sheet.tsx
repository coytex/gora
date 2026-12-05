import { useMemo, type ComponentProps } from "react"
import { useAtom } from "jotai"
import { useT } from "../../../../../lib/i18n"
import { cn } from "../../../../../lib/utils"
import { PhoneSheet, PhoneSheetRow } from "../../phone-sheet"
import type { AgentModelSelector } from "../../../../agents/components/agent-model-selector"
import { familyVariant, groupModelFamilies } from "../../../../agents/components/model-picker-options"
import { chatProviderStatus, selectableChatProviders, type ChatProviderId } from "../../../../agents/lib/chat-provider"
import { chatReasoningAtomFamily } from "../../../../agents/lib/chat-reasoning"
import { useProviderAvailability } from "../../../../agents/hooks/use-provider-availability"
import { useReasoningCapability } from "../../../../agents/hooks/use-reasoning-capability"
import {
  fitReasoningSelection,
  hasReasoningChoice,
  reasoningLevelLabel,
  ultraKeepsLevel,
  type ReasoningSelection,
} from "../../../../../../shared/model-config"

export type PhoneModelProps = ComponentProps<typeof AgentModelSelector>

const SHORT_LABELS: Partial<Record<string, string>> = { "claude-code": "Claude", codex: "Codex", kimi: "Kimi", cursor: "Cursor" }

/** The provider's short name for the pill and the tabs («Claude», «Codex», «Kimi»; a connected engine keeps its own label). */
export function providerShortLabel(id: ChatProviderId, statusLabel?: string | null): string {
  return SHORT_LABELS[id] ?? statusLabel ?? id
}

interface Row { key: string; label: string; detail?: string | null; selected: boolean; select: () => void }
interface Choice { key: string; label: string; selected: boolean; select: () => void }

/** Sheet 13: provider tabs, the model rows, the depth of thinking, and a way into the full list of the desktop picker. */
export function PhoneModelSheet({ props, onClose, onAll }: { props: PhoneModelProps; onClose: () => void; onAll: () => void }) {
  const t = useT()
  const { selectedAgentId: provider, claude, codex } = props
  const availability = useProviderAvailability().data
  const ids = useMemo(() => {
    const list = selectableChatProviders(availability) as ChatProviderId[]
    return list.includes(provider) ? list : [provider, ...list]
  }, [availability, provider])
  const switchable = props.allowProviderSwitch !== false
  const canPick = switchable || Boolean(props.onContinueWithProvider)

  const families = useMemo(() => (codex.showThinking === false ? groupModelFamilies(codex.models) : null), [codex.models, codex.showThinking])
  const codexFamily = families?.find((f) => f.variants.some((v) => v.model.id === codex.selectedModelId)) ?? null
  const codexLevel = codexFamily?.variants.find((v) => v.model.id === codex.selectedModelId)?.level ?? null

  const claudeOption = claude.models.find((m) => m.id === claude.selectedModelId) ?? (claude.selectedModelId ? { id: claude.selectedModelId } : null)
  const capability = useReasoningCapability({ provider, claudeModel: claudeOption, claudeCustom: claude.hasCustomModelConfig })
  const [selection, setSelection] = useAtom(useMemo(() => chatReasoningAtomFamily({ subChatId: props.modelScope ?? "", provider }), [props.modelScope, provider]))
  const pick = (next: ReasoningSelection) => { setSelection(next); props.onReasoningChange?.(next) }

  const rows: Row[] = []
  if (provider === "claude-code" && !claude.hasCustomModelConfig) {
    for (const m of claude.models) {
      rows.push({ key: m.id, label: [m.name, m.version].filter(Boolean).join(" "), detail: m.description ?? null, selected: m.id === claude.selectedModelId, select: () => { claude.onSelectModel(m.id); onClose() } })
    }
  } else if (provider === "codex") {
    if (families) {
      for (const f of families) rows.push({ key: f.base, label: f.name, selected: f === codexFamily, select: () => { codex.onSelectModel(familyVariant(f, codexLevel).id); onClose() } })
    } else {
      for (const m of codex.models) rows.push({ key: m.id, label: m.name, selected: m.id === codex.selectedModelId, select: () => { codex.onSelectModel(m.id); onClose() } })
    }
  }

  let depth: Choice[] = []
  if (provider === "codex") {
    const levelled = codexFamily?.variants.filter((v) => v.level !== null && v.level !== "ultra") ?? []
    if (levelled.length > 1) depth = levelled.map((v) => ({ key: v.model.id, label: reasoningLevelLabel(v.level as never, t), selected: v.model.id === codex.selectedModelId, select: () => codex.onSelectModel(v.model.id) }))
  } else if (capability && hasReasoningChoice(capability)) {
    const fit = fitReasoningSelection(selection, capability)
    const keeps = ultraKeepsLevel(provider, capability)
    const shown = fit.ultra ? fit.level : fit.level ?? capability.defaultLevel
    const store = (level: ReasoningSelection["level"], ultra: boolean): ReasoningSelection => ({ level: !ultra && level === capability.defaultLevel ? null : level, ultra })
    depth = capability.levels.map((level) => ({ key: level, label: reasoningLevelLabel(level, t), selected: (keeps || !fit.ultra) && shown === level, select: () => pick(store(level, keeps && fit.ultra)) }))
    if (!capability.defaultLevel) depth.unshift({ key: "default", label: reasoningLevelLabel(null, t), selected: (keeps || !fit.ultra) && fit.level === null, select: () => pick({ level: null, ultra: keeps && fit.ultra }) })
    if (capability.ultra) depth.push({ key: "ultra", label: t("phoneChat.model.ultra"), selected: fit.ultra, select: () => pick(store(keeps ? fit.level : null, !fit.ultra)) })
  }

  return (
    <PhoneSheet open onOpenChange={(open) => { if (!open) onClose() }} title={t("phoneChat.model.title")} className="gora-pm-sheet" bodyClassName="gora-pm-body">
      {ids.length > 1 && (
        <div className="gora-seg" role="tablist" aria-label={t("phoneChat.model.providers")} data-scroll={ids.length > 4 || undefined}>
          {ids.map((id) => {
            const label = providerShortLabel(id, chatProviderStatus(availability, id)?.label)
            return (
              <button key={id} type="button" role="tab" aria-selected={id === provider} className="gora-seg-item" data-on={id === provider || undefined} disabled={!canPick && id !== provider}
                onClick={() => {
                  if (id === provider) return
                  if (!switchable) { props.onContinueWithProvider?.(id); onClose(); return }
                  props.onSelectedAgentIdChange(id)
                }}>{label}</button>
            )
          })}
        </div>
      )}
      {!switchable && <p className="gora-pm-hint">{t("phoneChat.model.locked")}</p>}
      {rows.length > 0 && (
        <div className="gora-pm-rows" role="radiogroup">
          {rows.map((row) => (
            <PhoneSheetRow key={row.key} selected={row.selected} onClick={row.select} trailing={<span className={cn("gora-radio", row.selected && "gora-radio-on")} aria-hidden="true" />}>
              <span className="gora-pm-name">{row.label}</span>
              {row.detail && <span className="gora-pm-detail">{row.detail}</span>}
            </PhoneSheetRow>
          ))}
        </div>
      )}
      {depth.length > 0 && (
        <>
          <div className="gora-pm-legend">{t("phoneChat.model.depth")}</div>
          <div className="gora-seg" role="radiogroup" aria-label={t("phoneChat.model.depth")}>
            {depth.map((d) => <button key={d.key} type="button" role="radio" aria-checked={d.selected} className="gora-seg-item" data-on={d.selected || undefined} onClick={d.select}>{d.label}</button>)}
          </div>
        </>
      )}
      <PhoneSheetRow onClick={onAll}>{t("phoneChat.model.all")}</PhoneSheetRow>
    </PhoneSheet>
  )
}
