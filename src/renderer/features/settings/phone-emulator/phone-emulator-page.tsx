import { useState } from "react"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "../../../components/ui/dialog"
import { ExternalLink } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { trpc } from "../../../lib/trpc"
import type { EmulatorStatus } from "../../../../shared/mobile-emulator"
import { SettingsGroup, SettingsRow, SettingsSection } from "../settings-layout"
import { formatBytes, formatDuration, percentOf } from "../local-models/format"
import "../local-models/local-models.css"
import { CopyLine } from "./copy-line"
import { IphoneSection } from "./iphone-section"
import "./phone-emulator.css"

/** The one-time owner command: allow the service user now (setfacl) and after every reboot (a udev rule, like the one this host keeps). */
export const kvmCommand = (user: string) => {
  const name = /^[a-z_][a-z0-9_-]{0,31}$/i.test(user) ? user : "gora"
  return `setfacl -m u:${name}:rw /dev/kvm && echo 'KERNEL=="kvm", RUN+="/usr/bin/setfacl -m u:${name}:rw /dev/kvm"' > /etc/udev/rules.d/65-gora-kvm.rules`
}
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export type EmulatorHeadline = "unavailable" | "busy" | "failed" | "installed" | "missing"

/** The one word the top row shows: what the owner can do next follows from it. */
export function emulatorHeadline(status: Pick<EmulatorStatus, "available" | "installed" | "job">): EmulatorHeadline {
  if (!status.available) return "unavailable"
  if (["manifest", "downloading", "extracting", "building", "removing"].includes(status.job.phase)) return "busy"
  if (status.job.phase === "failed" && !status.installed) return "failed"
  return status.installed ? "installed" : "missing"
}

const TONE: Record<EmulatorHeadline, string | undefined> = { unavailable: "warning", busy: "busy", failed: "error", installed: "ok", missing: undefined }

/** Settings → ИИ → Эмулятор телефона: install, update and remove the Android emulator; the iPhone line reads the paired Mac. */
export function PhoneEmulatorPage() {
  const t = useT()
  const utils = trpc.useUtils()
  const [licenseOpen, setLicenseOpen] = useState(false)
  const status = trpc.mobileEmulator.status.useQuery(undefined, {
    refetchInterval: (query) => (query.state.data && query.state.data.job.phase !== "idle" && ["manifest", "downloading", "extracting", "building", "removing"].includes(query.state.data.job.phase) ? 1000 : 6000),
  })
  const openLicense = () => { void utils.mobileEmulator.license.invalidate(); setLicenseOpen(true) }
  const refresh = () => { void utils.mobileEmulator.status.invalidate() }
  const install = trpc.mobileEmulator.install.useMutation({ onSuccess: (result) => { if (!result.ok && result.code === "LICENSE_REQUIRED") openLicense(); else if (!result.ok) toast.error(t(`mobileEmulator.errors.${result.code}` as never)); refresh() }, onError: (error) => toast.error(messageOf(error)) })
  const cancel = trpc.mobileEmulator.cancel.useMutation({ onSuccess: refresh })
  const remove = trpc.mobileEmulator.remove.useMutation({ onSuccess: (result) => { if (!result.ok) toast.error(t(`mobileEmulator.errors.${result.code}` as never)); refresh() }, onError: (error) => toast.error(messageOf(error)) })
  const check = trpc.mobileEmulator.check.useQuery(undefined, { enabled: status.data?.installed === true, staleTime: 5 * 60_000, retry: false })
  const s = status.data
  if (!s) return <SettingsSection title={t("mobileEmulator.page.title")} description={t("mobileEmulator.page.description")} data-testid="pe-loading" />
  const headline = emulatorHeadline(s)
  const busy = headline === "busy"
  const updateAvailable = check.data?.ok === true && check.data.info.updateAvailable
  const startInstall = () => (s.license.accepted ? install.mutate({ acceptLicense: false }) : openLicense())
  return <>
    <SettingsSection id="android" title={t("mobileEmulator.page.android")} description={t("mobileEmulator.page.description")} data-testid="pe-android">
      <SettingsGroup>
        <SettingsRow label={t("mobileEmulator.status.label")} description={headline === "failed" && s.job.error ? <span className="lm-error" data-testid="pe-error">{t(`mobileEmulator.errors.${s.job.error.code}` as never)}{s.job.error.message ? ` (${s.job.error.message.slice(0, 160)})` : ""}</span> : headline === "unavailable" ? t("mobileEmulator.status.unavailableNote") : headline === "installed" && updateAvailable ? t("mobileEmulator.status.updateNote") : undefined}>
          <span className="settings-status" data-tone={TONE[headline]} data-testid="pe-headline"><span className="settings-status-dot" />{t(`mobileEmulator.headline.${headline}` as never)}</span>
          {headline === "missing" || headline === "failed" ? <Button size="sm" onClick={startInstall} disabled={install.isPending} data-testid="pe-install">{headline === "failed" ? t("mobileEmulator.actions.retry") : t("mobileEmulator.actions.install")}</Button> : null}
          {headline === "installed" && updateAvailable ? <Button size="sm" variant="ghost" onClick={() => install.mutate({ acceptLicense: false, update: true })} disabled={install.isPending || s.devicesRunning > 0} data-testid="pe-update">{t("mobileEmulator.actions.update")}</Button> : null}
          {headline === "installed" || (headline === "failed" && (s.sdk.source === "managed" || s.image.present)) ? <Button size="sm" variant="ghost" onClick={() => remove.mutate()} disabled={remove.isPending || s.devicesRunning > 0} title={s.devicesRunning > 0 ? t("mobileEmulator.errors.IN_USE") : undefined} data-testid="pe-remove">{t("mobileEmulator.actions.remove")}</Button> : null}
        </SettingsRow>
        {busy ? <div className="lm-panel pe-progress" data-testid="pe-progress">
          <div className="lm-progress" role="progressbar" aria-valuenow={percentOf(s.job.bytes, s.job.total)} aria-valuemin={0} aria-valuemax={100}>
            <div className="lm-bar"><span style={{ width: `${s.job.phase === "downloading" ? percentOf(s.job.bytes, s.job.total) : 100}%` }} data-indeterminate={s.job.phase !== "downloading" || undefined} /></div>
            <span className="settings-row-description">
              {s.job.steps > 0 ? `${t("mobileEmulator.progress.step", { step: String(s.job.step), steps: String(s.job.steps) })} · ` : ""}
              {s.job.phase === "downloading" || s.job.phase === "extracting" ? t(`mobileEmulator.phase.${s.job.phase}` as never, { name: t(`mobileEmulator.component.${s.job.component ?? "emulator"}` as never) }) : t(`mobileEmulator.phase.${s.job.phase}` as never)}
              {s.job.phase === "downloading" && s.job.total > 0 ? ` · ${t("mobileEmulator.progress.bytes", { done: formatBytes(t, s.job.bytes), total: formatBytes(t, s.job.total) })}` : ""}
              {s.job.phase === "downloading" && s.job.bytesPerSec > 0 ? ` · ${t("mobileEmulator.progress.speed", { speed: formatBytes(t, s.job.bytesPerSec) })}` : ""}
              {s.job.phase === "downloading" && s.job.bytesPerSec > 1 ? ` · ${t("mobileEmulator.progress.eta", { eta: formatDuration(t, (s.job.total - s.job.bytes) / s.job.bytesPerSec) })}` : ""}
            </span>
          </div>
          {s.job.phase !== "removing" ? <div className="lm-panel-actions"><Button size="sm" variant="ghost" onClick={() => cancel.mutate()} data-testid="pe-cancel">{t("mobileEmulator.actions.cancel")}</Button></div> : null}
        </div> : null}
        {s.rootDaemonAllowed && s.rootless !== true ? <div className="lm-panel"><p className="lm-note lm-error" data-testid="pe-root-daemon">{t("mobileEmulator.status.rootDaemon")}</p></div> : null}
        <SettingsRow label={t("mobileEmulator.kvm.label")} description={s.kvm === "denied" ? t("mobileEmulator.kvm.deniedNote") : undefined}>
          <span className="settings-status" data-tone={s.kvm === "ok" ? "ok" : s.kvm === "denied" ? "error" : undefined} data-testid="pe-kvm"><span className="settings-status-dot" />{t(`mobileEmulator.kvm.${s.kvm}` as never)}</span>
        </SettingsRow>
        {s.kvm === "denied" ? <div className="lm-panel"><CopyLine text={kvmCommand(s.serviceUser)} label={t("mobileEmulator.copy")} /></div> : null}
        <SettingsRow label={t("mobileEmulator.image.label")} description={s.image.name}>
          <span className="settings-status" data-tone={s.image.present ? "ok" : undefined} data-testid="pe-image"><span className="settings-status-dot" />{s.image.present ? `${t("mobileEmulator.image.present")}${s.image.sizeBytes ? ` · ${formatBytes(t, s.image.sizeBytes)}` : ""}` : t("mobileEmulator.image.missing")}</span>
        </SettingsRow>
        <SettingsRow label={t("mobileEmulator.sdk.label")} description={s.sdk.source === "managed" ? t("mobileEmulator.sdk.managed") : s.sdk.source === "external" ? t("mobileEmulator.sdk.external") : undefined}>
          <span className="settings-status" data-tone={s.sdk.emulator && s.sdk.platformTools && s.sdk.systemImage ? "ok" : undefined} data-testid="pe-sdk"><span className="settings-status-dot" />{s.sdk.emulator && s.sdk.platformTools && s.sdk.systemImage ? t("mobileEmulator.sdk.present") : t("mobileEmulator.sdk.missing")}</span>
        </SettingsRow>
        <SettingsRow label={t("mobileEmulator.devices.label")}><span className="settings-row-description" data-testid="pe-devices">{t("mobileEmulator.devices.value", { count: String(s.devicesRunning) })}</span></SettingsRow>
        <SettingsRow label={t("mobileEmulator.disk.label")}><span className="settings-row-description" data-testid="pe-disk">{s.diskFreeBytes === null ? t("mobileEmulator.disk.used", { used: formatBytes(t, s.diskUsedBytes) }) : s.diskUsedBytes === 0 ? t("mobileEmulator.disk.free", { free: formatBytes(t, s.diskFreeBytes) }) : t("mobileEmulator.disk.value", { used: formatBytes(t, s.diskUsedBytes), free: formatBytes(t, s.diskFreeBytes) })}</span></SettingsRow>
      </SettingsGroup>
    </SettingsSection>
    <IphoneSection />
    {licenseOpen ? <LicenseDialog onClose={() => setLicenseOpen(false)} onAccept={(hash) => { setLicenseOpen(false); install.mutate({ acceptLicense: true, licenseHash: hash }) }} /> : null}
  </>
}

/** The Android SDK licence: its text from Google's list and a link; nothing is downloaded before «Принимаю». */
export function LicenseDialog({ onClose, onAccept }: { onClose: () => void; onAccept: (licenseHash: string) => void }) {
  const t = useT()
  const license = trpc.mobileEmulator.license.useQuery(undefined, { staleTime: 5 * 60_000, retry: false })
  const data = license.data?.ok ? license.data.license : null
  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="lm-sheet" data-testid="pe-license">
      <DialogTitle asChild><h2>{t("mobileEmulator.license.title")}</h2></DialogTitle>
      <p className="lm-note">{t("mobileEmulator.license.intro")}</p>
      <a className="pe-link" href={data?.url ?? "https://developer.android.com/studio/terms"} target="_blank" rel="noreferrer noopener" data-testid="pe-license-link">{t("mobileEmulator.license.link")}<ExternalLink className="h-3 w-3" /></a>
      {license.isLoading ? <p className="lm-note">{t("mobileEmulator.license.loading")}</p> : null}
      {license.data && !license.data.ok ? <p className="lm-note lm-error" data-testid="pe-license-error">{t("mobileEmulator.license.failed")}</p> : null}
      {data ? <pre className="pe-license-text" tabIndex={0}>{data.text}</pre> : null}
      <div className="lm-panel-actions">
        <Button onClick={() => { if (data) onAccept(data.hash) }} disabled={!data} data-testid="pe-accept">{t("mobileEmulator.license.accept")}</Button>
        <Button variant="ghost" onClick={onClose}>{t("mobileEmulator.actions.cancel")}</Button>
      </div>
    </DialogContent>
  </Dialog>
}
