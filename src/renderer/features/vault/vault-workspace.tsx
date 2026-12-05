import { useState } from "react"
import { useAtomValue } from "jotai"
import { selectedAgentChatIdAtom } from "../agents/atoms"
import { useAgentSubChatStore } from "../agents/stores/sub-chat-store"
import { useRuntimeTarget } from "../../lib/runtime-target"
import { VaultPanel } from "./vault-panel"
import { PrivateExecutionPanel } from "./private-execution/panel"
import { privateExecutionOwnerApi } from "./private-execution/api"
import { SettingsSection } from "../settings/settings-layout"
import { useT } from "../../lib/i18n"

export function VaultWorkspace({ embedded = false }: { embedded?: boolean } = {}) {
  const t = useT()
  const { target } = useRuntimeTarget()
  const selectedChatId = useAtomValue(selectedAgentChatIdAtom)
  const chatId = useAgentSubChatStore(state => state.chatId)
  const subChatId = useAgentSubChatStore(state => state.activeSubChatId)
  const [request, setRequest] = useState<{ identity: string; id: string }>()
  const identity = target?.kind === "server" ? `${target.serverId}:${target.profileId}` : "local"
  const requestId = request?.identity === identity ? request.id : undefined
  const hasContext = selectedChatId === chatId && !!subChatId
  const tasks = target?.kind === "server" && target.status === "connected" && <PrivateExecutionPanel
    key={identity}
    api={privateExecutionOwnerApi}
    embedded={embedded}
    onSelectRequest={id => setRequest({ identity, id })}
    chatId={hasContext ? chatId ?? undefined : undefined}
    subChatId={hasContext ? subChatId ?? undefined : undefined}
  />
  if (embedded) return <div key={identity} className="settings-stack" style={{ gap: 40 }}>
    <VaultPanel key={`${identity}:${requestId ?? "files"}`} disclosureRequestId={requestId} embedded />
    {tasks && <SettingsSection id="private-tasks" title={t("life.workspace.privateTasksTitle")} description={t("life.workspace.privateTasksDescription")}>{tasks}</SettingsSection>}
  </div>
  return <div key={identity} className="space-y-6">
    <VaultPanel key={`${identity}:${requestId ?? "files"}`} disclosureRequestId={requestId} />
    {tasks}
  </div>
}
