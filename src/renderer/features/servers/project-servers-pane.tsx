import { toast } from "sonner"
import { trpc, trpcClient } from "../../lib/trpc"
import { translate, useT } from "../../lib/i18n"
import { Checkbox } from "../../components/ui/checkbox"
import { ServerStatusBadge, useServersLive } from "./server-status"
import { SettingsCaption, SettingsGroup, SettingsRow, SettingsStatus } from "../settings/settings-layout"

export function ProjectServersPane({ projectId, embedded = false }: { projectId?: string; embedded?: boolean }) {
  const t = useT()
  useServersLive()
  const utils = trpc.useUtils()
  const all = trpc.servers.list.useQuery()
  const attached = trpc.servers.listForProject.useQuery({ projectId: projectId ?? "" }, { enabled: !!projectId })

  if (!projectId) return <SettingsCaption className="p-6">{t("settings.servers.projectPane.pickProject")}</SettingsCaption>
  const ids = new Set((attached.data ?? []).map(s => s.id))

  const toggle = async (serverId: string, on: boolean) => {
    try {
      if (on) await trpcClient.servers.attach.mutate({ projectId, serverId })
      else await trpcClient.servers.detach.mutate({ projectId, serverId })
      void utils.servers.listForProject.invalidate({ projectId })
    } catch (e) { toast.error(e instanceof Error ? e.message : translate("settings.servers.projectPane.toggleError")) }
  }

  const servers = all.data ?? []
  const list = (
    <div className={embedded ? "settings-stack settings-stack-tight" : "settings-form-body settings-page-body"}>
      <SettingsGroup>
        {servers.length === 0 && <SettingsStatus tone="neutral">{t("settings.servers.projectPane.none")}</SettingsStatus>}
        {servers.map(s => (
          <SettingsRow key={s.id} label={<label htmlFor={`project-server-${s.id}`} className="cursor-pointer">{s.name}</label>} description={<span className="settings-collection-mono">{s.username}@{s.host ?? "—"}</span>}>
            <ServerStatusBadge status={s.status} detail={s.statusDetail} />
            <Checkbox id={`project-server-${s.id}`} aria-label={t("settings.servers.projectPane.allow", { name: s.name })} checked={ids.has(s.id)} onCheckedChange={(v) => void toggle(s.id, v === true)} />
          </SettingsRow>
        ))}
      </SettingsGroup>
      {!embedded && <SettingsCaption>{t("settings.servers.projectPane.hint")}</SettingsCaption>}
    </div>
  )
  return embedded ? list : <div className="h-full overflow-y-auto">{list}</div>
}
