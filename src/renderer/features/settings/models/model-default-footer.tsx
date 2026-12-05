import { toast } from "sonner"
import { choiceLabel } from "../../../../shared/model-config"
import { isOpenAICompatibleProviderId } from "../../../../shared/openai-compatible"
import { useT } from "../../../lib/i18n"
import type { ReasoningSelection } from "../../../../shared/model-config"
import { choiceFromSelection, sameChoice, useChatModelChoice, useModelsConfig } from "./use-models-config"

/**
 * Under the composer's model list: a pick there is this chat's own model
 * (saved on the server); "Make default" makes it the shared default
 * (Settings → Models) and "Same as in settings" lets the chat follow it again.
 */
export function ModelDefaultFooter({ subChatId, provider, modelId, reasoning, onOpenSettings }: {
  subChatId?: string
  provider: string
  modelId: string | null | undefined
  /** The chat's level and «Ультракод» (Codex: only «Ультракод»; its level is in the id). */
  reasoning?: ReasoningSelection | null
  onOpenSettings: () => void
}) {
  const t = useT()
  const { config, save, saving } = useModelsConfig({ catalog: false })
  const { override, remember } = useChatModelChoice(subChatId)
  const choice = choiceFromSelection(provider, modelId, reasoning ?? null)
  const current = config?.default
  const isDefault = sameChoice(current, choice)
  // A local (OpenAI-compatible) connection is picked as a default in Settings → Models:
  // the choice built here would pair it with the composer's Claude model id.
  const canBeDefault = !isOpenAICompatibleProviderId(provider)
  return (
    <div className="space-y-1 border-t border-border px-3 py-2 text-meta text-muted-foreground">
      <p>{isDefault && !override ? t("settings.models.footer.isDefault") : override ? t("settings.models.footer.own") : t("settings.models.footer.thisChatOnly")}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {!isDefault && canBeDefault && (
          <button
            type="button"
            disabled={saving || !config}
            className="font-medium text-foreground underline-offset-2 hover:underline disabled:opacity-50"
            onClick={() => {
              void save({ default: choice }).then(() => {
                remember(null)
                toast.success(t("settings.models.footer.toastDefault", { label: choiceLabel(choice, undefined, t) }))
              })
            }}
          >
            {t("settings.models.footer.makeDefault")}
          </button>
        )}
        {override && (
          <button type="button" className="underline-offset-2 hover:underline" onClick={() => remember(null)}>{t("settings.models.footer.followSettings")}</button>
        )}
        <button type="button" className="underline-offset-2 hover:underline" onClick={onOpenSettings}>{t("settings.models.footer.configure")}</button>
      </div>
    </div>
  )
}
