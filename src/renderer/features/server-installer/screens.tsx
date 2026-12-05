/** Presentational pieces of the installer screens. No data fetching here. */
import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { AnimatePresence, motion } from "motion/react"
import { Checkbox } from "../../components/ui/checkbox"
import { cn } from "../../lib/utils"
import { useT } from "../../lib/i18n"
import { GORA_DURATION, transitionOf } from "../../lib/gora-motion"
import { HOSTING_PARTNERS, partnerHref, type RemoteAccess } from "../../../shared/server-installer"
import { useShellMeta, type ShellHandlers, type ShellMeta } from "../onboarding/wizard-shell"
import { H1, Plain, Second, Sub, TextInput } from "../onboarding/wizard-ui"
import type { WIconName } from "../onboarding/wizard-icons"

/**
 * Where the installer is mounted. Inside the first-run wizard (`embedded`) the wizard shell owns the window: the
 * screens only publish their place in it (step, picture, remark, «← Назад») and draw the left column. In the Settings
 * dialog there is no shell: the screens draw one column, and `registerBack` hands the «one screen back» to the dialog's
 * own arrow row.
 */
export interface InstallerHost {
  embedded: boolean
  registerBack?: (handler: (() => void) | null) => void
  /** The host draws the «one screen back» arrow in its own header row (the Settings dialog). */
  backInHeader?: boolean
}
export const InstallerHostContext = createContext<InstallerHost>({ embedded: false })

export interface ScreenProps {
  title: string
  lead?: string
  /** A mark before the title (an error, a check). */
  icon?: WIconName
  tone?: "bad" | "good" | "warn"
  /** Where this screen sits in the wizard (ignored outside it). */
  shell?: ShellMeta
  handlers?: ShellHandlers
  children?: ReactNode
}

export function Screen({ title, lead, icon, tone, shell, handlers, children }: ScreenProps) {
  const host = useContext(InstallerHostContext)
  const { embedded, registerBack, backInHeader } = host
  const onBack = handlers?.onBack
  useEffect(() => {
    if (embedded || !backInHeader || !registerBack) return
    registerBack(onBack ?? null)
    return () => registerBack(null)
  }, [embedded, backInHeader, registerBack, onBack])
  useShellMeta(shell ?? { id: `plain:${title}`, path: "main", step: 2, p: 0.33 }, handlers)
  return (
    <div className="w-full text-foreground" data-testid="installer-screen" data-embedded={embedded ? "true" : undefined} data-gora-motion>
      <H1 icon={icon} tone={tone}>{title}</H1>
      {lead ? <Sub>{lead}</Sub> : null}
      {children}
    </div>
  )
}

/** A small framed note: the Tailscale sign-in link, a hint that must not be missed. */
export function Note({ tone = "info", children }: { tone?: "info" | "warn" | "error"; children: ReactNode }) {
  return (
    <p role={tone === "error" ? "alert" : undefined} className={cn("mb-4 rounded-lg border px-3 py-2.5 text-[13.5px] text-pretty", tone === "error" ? "border-negative/40 text-negative" : tone === "warn" ? "border-hairline-strong text-foreground" : "border-hairline text-muted-foreground")}>
      {children}
    </p>
  )
}

/** Hosting partners: the first one is the button, «Другой хостинг» unfolds the rest. Links open in the system browser and are always marked. */
export function PartnerLinks({ onOpen, onCopyNote }: { onOpen: (url: string) => void; onCopyNote?: ReactNode }) {
  const t = useT()
  const [more, setMore] = useState(false)
  const [first, ...rest] = HOSTING_PARTNERS
  if (!first) return null
  return (
    <div data-testid="partner-links">
      <div className="my-[9px] flex flex-nowrap items-center gap-3 max-[1090px]:flex-wrap">
        <Second icon="out" data-partner={first.id} onClick={() => onOpen(partnerHref(first))}>{t("serverInstaller.rent.s1Open", { name: first.name })}</Second>
        {rest.length > 0 && <Plain className="text-[13.5px]" aria-expanded={more} onClick={() => setMore(!more)}>{t("serverInstaller.rent.s1Other")}</Plain>}
      </div>
      <AnimatePresence initial={false}>
        {more && (
          <motion.ul className="mb-2 overflow-hidden" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={transitionOf(GORA_DURATION.base)}>
            <li className="hidden pb-1 text-[12.5px] text-muted-foreground [@media(max-height:760px)]:block">{t("serverInstaller.rent.s1Note")}</li>
            {rest.map((partner) => (
              <li key={partner.id} className="py-1">
                <Plain data-partner={partner.id} className="text-[13.5px]" onClick={() => onOpen(partnerHref(partner))}>{partner.name}</Plain>
                <span className="text-[13px] text-muted-foreground"> · {t(partner.region === "ru" ? "serverInstaller.rent.partnerRu" : "serverInstaller.rent.partnerIntl")}</span>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
      <p className="text-[12.5px] text-muted-foreground [@media(max-height:760px)]:hidden">{t("serverInstaller.rent.s1Note")}</p>
      {onCopyNote}
    </div>
  )
}

export function OptionCheck({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-[9px] py-1">
      <Checkbox className="mt-[3px]" checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} />
      <span>{label}</span>
    </label>
  )
}

export function RemoteAccessPicker({ value, onChange, guidePort }: { value: RemoteAccess; onChange: (v: RemoteAccess) => void; guidePort: number }) {
  const t = useT()
  const options: Array<{ id: RemoteAccess; label: string }> = [
    { id: "none", label: t("serverInstaller.check.remoteNone") },
    { id: "tailscale", label: t("serverInstaller.check.remoteTailscale") },
    { id: "cloudflared", label: t("serverInstaller.check.remoteCloudflared") },
    { id: "wireguard", label: t("serverInstaller.check.remoteWireguard") },
  ]
  return (
    <div role="radiogroup" aria-label={t("serverInstaller.check.remote")} className="flex flex-col gap-1" data-testid="remote-access">
      <div className="font-medium text-foreground">{t("serverInstaller.check.remote")}</div>
      {options.map((option) => (
        <button key={option.id} type="button" role="radio" aria-checked={value === option.id} onClick={() => onChange(option.id)} className="flex items-center gap-2 rounded-md py-0.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-primary">
          <span className={cn("flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors", value === option.id ? "border-primary" : "border-hairline-strong")}>
            <motion.span className="h-2 w-2 rounded-full bg-primary" initial={false} animate={{ scale: value === option.id ? 1 : 0, opacity: value === option.id ? 1 : 0 }} transition={transitionOf(GORA_DURATION.fast)} />
          </span>
          <span>{option.label}</span>
        </button>
      ))}
      {value === "cloudflared" ? <p className="text-[13px] text-muted-foreground">{t("serverInstaller.check.guideCloudflared", { port: guidePort })}</p> : null}
      {value === "wireguard" ? <p className="text-[13px] text-muted-foreground">{t("serverInstaller.check.guideWireguard")}</p> : null}
    </div>
  )
}

/**
 * «Откуда взять Gora для сервера»: pick a local image file or type a registry reference. Used right under the checks
 * when there is no image at all (`needed`), and inside the protection settings to override the automatic source.
 */
export function ImageSourcePicker({ registryRef, onRegistryRef, onPickFile, onUseRegistry, canUseRegistry, needed }: {
  registryRef: string
  onRegistryRef: (value: string) => void
  onPickFile: () => void
  onUseRegistry: () => void
  canUseRegistry: boolean
  needed?: boolean
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-2" data-testid="image-source" data-needed={needed ? "true" : undefined}>
      <div className="font-medium text-foreground">{needed ? t("serverInstaller.image.needed") : t("serverInstaller.image.title")}</div>
      <div className="flex items-center gap-3">
        <Second className="h-9 text-[13.5px]" onClick={onPickFile}>{t("serverInstaller.image.pickFile")}</Second>
        <Plain className="text-[13px]" aria-expanded={open} onClick={() => setOpen(!open)}>{t("serverInstaller.image.registryToggle")}</Plain>
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div key="registry" className="overflow-hidden" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={transitionOf(GORA_DURATION.base)}>
            <div className="flex items-center gap-2 pt-0.5">
              <TextInput small value={registryRef} onChange={(e) => onRegistryRef(e.target.value)} aria-label={t("serverInstaller.image.registryLabel")} placeholder="registry.example.com/gora/gora-server:1" autoComplete="off" spellCheck={false} className="min-w-0 flex-1" />
              <Second className="h-[38px] shrink-0 text-[13.5px]" disabled={!canUseRegistry} onClick={onUseRegistry}>{t("serverInstaller.image.useRegistry")}</Second>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
