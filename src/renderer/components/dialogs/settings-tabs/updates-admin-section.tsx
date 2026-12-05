import { toast } from "sonner"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import { Switch } from "../../ui/switch"
import { SettingsSection } from "../../../features/settings/settings-layout"

const PRODUCT_LABEL: Record<string, string> = {
  "desktop-mac-arm64": "macOS (Apple silicon)",
  "desktop-mac-x64": "macOS (Intel)",
  "desktop-win-x64": "Windows",
  "desktop-linux-x64": "Linux",
  "android-arm64": "Android",
}

function sizeLabel(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * Settings → About → «Обновления на этом сервере»: the releases this server
 * offers its apps (desktop builds, the Android app), read-only, plus the
 * channel clients follow. Releases are published on the server with the
 * release CLI (scripts/release); nothing here installs anything. Hidden when
 * the server does not answer (an older server, or a role without settings).
 */
export function UpdatesAdminSection() {
  const t = useT()
  const utils = trpc.useUtils()
  const list = trpc.updates.list.useQuery(undefined, { retry: false, staleTime: 15_000 })
  const setChannel = trpc.updates.setChannel.useMutation({
    onSuccess: () => utils.updates.list.invalidate(),
    onError: () => toast.error(t("settingsGeneral.updatesAdmin.channelFailed")),
  })
  if (!list.data) return null
  const { channel, releases, hasKey, serverVersion } = list.data
  const products = [...new Set(releases.map((r) => r.product))]
  return (
    <SettingsSection title={t("settingsGeneral.updatesAdmin.title")} description={t("settingsGeneral.updatesAdmin.description", { version: serverVersion })}>
      <div className="settings-form-section divide-y divide-border">
        <div className="settings-row flex flex-col items-start justify-between gap-3 py-4 sm:flex-row sm:items-center">
          <div className="flex flex-col space-y-1">
            <span className="text-caption font-medium text-foreground">{t("settingsGeneral.updatesAdmin.channel")}</span>
            <span className="text-meta text-muted-foreground">{t("settingsGeneral.updatesAdmin.channelHint")}</span>
          </div>
          <Switch aria-label={t("settingsGeneral.updatesAdmin.channel")} checked={channel === "beta"} disabled={setChannel.isPending}
            onCheckedChange={(on) => setChannel.mutate({ channel: on ? "beta" : "stable" })} />
        </div>
        {!hasKey && (
          <div className="settings-row py-4 text-meta text-muted-foreground">{t("settingsGeneral.updatesAdmin.noKey")}</div>
        )}
        {hasKey && releases.length === 0 && (
          <div className="settings-row py-4 text-meta text-muted-foreground">{t("settingsGeneral.updatesAdmin.empty")}</div>
        )}
        {products.map((product) => (
          <div key={product} className="settings-row flex flex-col gap-2 py-4">
            <span className="text-caption font-medium text-foreground">{PRODUCT_LABEL[product] ?? product}</span>
            <ul className="flex flex-col gap-1">
              {releases.filter((r) => r.product === product).map((r) => (
                <li key={`${r.channel}-${r.version}`} className="flex flex-wrap items-baseline gap-x-3 text-meta text-muted-foreground">
                  <span className="text-foreground">{r.version}</span>
                  <span>{t("settingsGeneral.updatesAdmin.build", { build: r.build })}</span>
                  <span>{t(`settingsGeneral.updatesAdmin.channel_${r.channel}`)}</span>
                  <span>{sizeLabel(r.size)}</span>
                  <span>{new Date(r.publishedAt).toLocaleDateString()}</span>
                  {r.isLatest && <span className="text-foreground">{t("settingsGeneral.updatesAdmin.latest")}</span>}
                  {!r.verified && <span className="text-destructive">{t("settingsGeneral.updatesAdmin.unverified")}</span>}
                  {!r.compatible && <span>{t("settingsGeneral.updatesAdmin.incompatible", { version: r.minServerVersion })}</span>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </SettingsSection>
  )
}
