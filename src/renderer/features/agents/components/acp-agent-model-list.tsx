import { CommandGroup, CommandItem, CommandList } from "../../../components/ui/command"
import { Loader2 } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { isAcpChatAgentSelectable, type AcpChatAgent, type AcpChatAgentState, type AcpChatModel } from "../../../../shared/acp-chat-agents"
import { reasoningLevelLabel } from "../../../../shared/model-config"
import { OptionRow } from "./model-picker-parts"

/**
 * The model list of an ACP agent that runs on its own models (Antigravity, Grok, an owner's agent, OpenCode / Qwen Code
 * without an OpenRouter key): the agent's own default first, then what the agent itself listed, each with its levels.
 */
export function AcpAgentModelList({ models, chosen, defaultModelId, loading, search, onSelect }: {
  models: AcpChatModel[]
  /** The picked model id; empty = the agent's own default. */
  chosen: string
  defaultModelId: string | null
  loading: boolean
  search: string
  onSelect: (modelId: string) => void
}) {
  const t = useT()
  const needle = search.trim().toLowerCase()
  const shown = needle ? models.filter((model) => `${model.name} ${model.id}`.toLowerCase().includes(needle)) : models
  const defaultName = models.find((model) => model.id === defaultModelId)?.name ?? null
  return (
    <CommandList className="max-h-[280px] overflow-y-auto">
      <CommandGroup>
        {!needle && (
          <CommandItem value="acp-default" onSelect={() => onSelect("")} className="gap-2">
            <OptionRow label={t("chat.modelSelector.acp.ownDefault")} detail={defaultName} selected={!chosen} />
          </CommandItem>
        )}
        {shown.map((model) => (
          <CommandItem key={model.id} value={model.id} onSelect={() => onSelect(model.id)} className="gap-2">
            <OptionRow
              label={model.name}
              detail={model.id !== model.name ? model.id : null}
              hint={model.reasoning?.levels.length ? model.reasoning.levels.map((level) => reasoningLevelLabel(level, t)).join(" · ") : null}
              selected={chosen === model.id}
            />
          </CommandItem>
        ))}
      </CommandGroup>
      {loading && (
        <div role="status" className="flex items-center gap-2 px-3 py-3 text-meta text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("chat.modelSelector.loadingModels")}
        </div>
      )}
      {!loading && models.length === 0 && <p className="px-3 py-3 text-meta text-muted-foreground">{t("chat.modelSelector.acp.noModels")}</p>}
    </CommandList>
  )
}

const ACP_STATE_KEY: Record<Exclude<AcpChatAgentState, "ready">, string> = {
  unverified: "chat.modelSelector.acp.unverified",
  "not-installed": "chat.modelSelector.acp.notInstalled",
  "signed-out": "chat.modelSelector.acp.signedOut",
}

/**
 * How an ACP agent reads in the provider list: the short state under its name (nothing when it is ready), and whether it
 * can be picked. An agent that is not installed or signed in stays listed, but only the current one can be chosen.
 */
export function acpProviderRow(agent: Pick<AcpChatAgent, "state" | "detail" | "providerId">, selectedProviderId: string, t: (key: string) => string): { detail: string | null; blocked: boolean; title: string | undefined } {
  return {
    detail: agent.state === "ready" ? null : t(ACP_STATE_KEY[agent.state]),
    blocked: !isAcpChatAgentSelectable(agent) && agent.providerId !== selectedProviderId,
    title: agent.detail ?? undefined,
  }
}
