/**
 * «Инструменты агентов по умолчанию»: the programs Gora installs for its agents
 * by itself (CLI-Anything first), on the server and on this Mac. One group per
 * tool: filled rows, a status line per place, the automatic-install switch,
 * «Обновить» and «Удалить».
 */
import { toast } from "sonner"
import { Download, Loader2, Trash2 } from "../../../icons/gora"
import { SettingsGroup, SettingsRow, SettingsSection, SettingsStatus, type SettingsStatusTone } from "../../../features/settings/settings-layout"
import { useRuntimeTarget } from "../../../lib/runtime-target"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { IconAction } from "../../ui/icon-action"
import { Switch } from "../../ui/switch"
import { confirmDialog } from "../../ui/confirm-dialog"
import type { AgentToolErrorCode, AgentToolState, AgentToolStatus } from "../../../../main/lib/agent-tools/types"

/** Text of each tool lives in the language packs; a tool without an entry shows only its name. */
const DESCRIPTION_KEYS: Record<string, string> = {
  "cli-anything": "settingsAgents.agentTools.cliAnythingDescription",
}

const STATE_KEYS: Record<AgentToolState, string> = {
  installed: "settingsAgents.agentTools.state.installed",
  installing: "settingsAgents.agentTools.state.installing",
  error: "settingsAgents.agentTools.state.error",
  disabled: "settingsAgents.agentTools.state.disabled",
  absent: "settingsAgents.agentTools.state.absent",
}

const ERROR_KEYS: Record<AgentToolErrorCode, string> = {
  "root-refused": "settingsAgents.agentTools.error.rootRefused",
  "python-missing": "settingsAgents.agentTools.error.pythonMissing",
  "python-old": "settingsAgents.agentTools.error.pythonOld",
  "venv-failed": "settingsAgents.agentTools.error.venvFailed",
  "pip-failed": "settingsAgents.agentTools.error.pipFailed",
  "git-failed": "settingsAgents.agentTools.error.gitFailed",
  "skills-failed": "settingsAgents.agentTools.error.skillsFailed",
  unavailable: "settingsAgents.agentTools.error.unavailable",
  failed: "settingsAgents.agentTools.error.failed",
}

const TONES: Record<AgentToolState, SettingsStatusTone> = { installed: "ok", installing: "busy", error: "error", disabled: "neutral", absent: "neutral" }

interface ToolView { id: string; name: string; homepage: string; status: AgentToolStatus }

/** Polls while anything is being installed. */
const pollWhileBusy = (data: ToolView[] | undefined) => (data?.some((tool) => tool.status.state === "installing") ? 2000 : false)

export function AgentToolsCard({ serverReady }: { serverReady: boolean }) {
  const t = useT()
  const { target } = useRuntimeTarget()
  // The «Сервер» rows are for a connected server; on a Mac that runs by itself there is only «Этот Mac».
  const showServer = serverReady && target?.kind !== "local"
  const server = trpc.agentTools.status.useQuery(undefined, { enabled: showServer, refetchInterval: (query: { state: { data: ToolView[] | undefined } }) => pollWhileBusy(query.state.data) })
  const mac = trpc.agentToolsLocal.status.useQuery(undefined, { retry: false, refetchInterval: (query: { state: { data: ToolView[] | undefined } }) => pollWhileBusy(query.state.data) })
  const utils = trpc.useUtils()
  const refresh = () => Promise.all([utils.agentTools.status.invalidate(), utils.agentToolsLocal.status.invalidate()])
  const fail = (title: string) => (error: { message: string }) => toast.error(title, { description: error.message })

  const serverSetAuto = trpc.agentTools.setAuto.useMutation({ onSettled: refresh, onError: fail(t("settingsAgents.agentTools.toast.changeFailed")) })
  const serverUpdate = trpc.agentTools.update.useMutation({ onSettled: refresh, onError: fail(t("settingsAgents.agentTools.toast.updateFailed")) })
  const serverRemove = trpc.agentTools.remove.useMutation({ onSettled: refresh, onError: fail(t("settingsAgents.agentTools.toast.removeFailed")) })
  const macSetAuto = trpc.agentToolsLocal.setAuto.useMutation({ onSettled: refresh, onError: fail(t("settingsAgents.agentTools.toast.changeFailed")) })
  const macUpdate = trpc.agentToolsLocal.update.useMutation({ onSettled: refresh, onError: fail(t("settingsAgents.agentTools.toast.updateFailed")) })
  const macRemove = trpc.agentToolsLocal.remove.useMutation({ onSettled: refresh, onError: fail(t("settingsAgents.agentTools.toast.removeFailed")) })

  const macTools = mac.data as ToolView[] | undefined
  const serverTools = showServer ? (server.data as ToolView[] | undefined) : undefined
  const tools = (serverTools ?? macTools ?? []).map((tool) => ({ id: tool.id, name: tool.name }))

  const places = (id: string) => [
    ...(serverTools ? [{ key: "server", label: t("settingsAgents.agentTools.target.server"), status: serverTools.find((tool) => tool.id === id)?.status, setAuto: serverSetAuto, update: serverUpdate, remove: serverRemove }] : []),
    ...(macTools ? [{ key: "mac", label: t("settingsAgents.agentTools.target.mac"), status: macTools.find((tool) => tool.id === id)?.status, setAuto: macSetAuto, update: macUpdate, remove: macRemove }] : []),
  ]

  const askRemove = async (name: string, label: string) =>
    confirmDialog({
      title: t("settingsAgents.agentTools.removeTitle", { name, target: label }),
      description: t("settingsAgents.agentTools.removeDescription"),
      confirmText: t("settingsAgents.agentTools.remove"),
      destructive: true,
    })

  return (
    <SettingsSection title={t("settingsAgents.agentTools.title")} description={t("settingsAgents.agentTools.description")}>
      {tools.length === 0 && <SettingsStatus tone="busy" className="px-2 py-1">{t("settingsAgents.shared.loading")}</SettingsStatus>}
      {tools.map((tool) => (
        <SettingsGroup key={tool.id} aria-label={tool.name}>
          <SettingsRow label={tool.name} description={DESCRIPTION_KEYS[tool.id] ? t(DESCRIPTION_KEYS[tool.id]!) : undefined} />
          {places(tool.id).map((place) => {
            const status = place.status
            if (!status) return null
            const busy = status.state === "installing"
            const version = status.version ? (status.outdated ? t("settingsAgents.agentTools.versionOutdated", { version: status.version, pinned: status.pinnedVersion }) : t("settingsAgents.agentTools.version", { version: status.version })) : null
            const reason = status.error ? t(ERROR_KEYS[status.error.code] ?? ERROR_KEYS.failed, { version: status.error.detail }) : null
            return (
              <div key={place.key} className="contents" data-agent-tool-target={place.key}>
                <SettingsRow label={place.label} description={reason ?? version ?? undefined}>
                  <SettingsStatus tone={TONES[status.state]}>{t(STATE_KEYS[status.state])}</SettingsStatus>
                  <IconAction label={t("settingsAgents.agentTools.update")} disabled={busy} onClick={() => place.update.mutate({ id: tool.id })}>
                    {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Download aria-hidden="true" className="h-4 w-4" />}
                  </IconAction>
                  <IconAction label={t("settingsAgents.agentTools.remove")} danger disabled={busy || (status.state !== "installed" && status.state !== "error")} onClick={async () => { if (await askRemove(tool.name, place.label)) place.remove.mutate({ id: tool.id }) }}>
                    <Trash2 aria-hidden="true" className="h-4 w-4" />
                  </IconAction>
                </SettingsRow>
                <SettingsRow label={t("settingsAgents.agentTools.auto")} description={place.key === "mac" ? t("settingsAgents.agentTools.autoMacHint") : undefined}>
                  <Switch aria-label={`${t("settingsAgents.agentTools.auto")}: ${place.label}`} checked={status.auto} onCheckedChange={(auto) => place.setAuto.mutate({ id: tool.id, auto })} />
                </SettingsRow>
              </div>
            )
          })}
        </SettingsGroup>
      ))}
    </SettingsSection>
  )
}

/** The footer entry that opens the card. */
export function AgentToolsFooterRow({ onOpen }: { onOpen: () => void }) {
  const t = useT()
  return (
    <SettingsRow label={t("settingsAgents.agentTools.open")} description={t("settingsAgents.agentTools.openHint")}>
      <IconAction label={t("settingsAgents.agentTools.open")} onClick={onOpen}><Download aria-hidden="true" className="h-4 w-4" /></IconAction>
    </SettingsRow>
  )
}
