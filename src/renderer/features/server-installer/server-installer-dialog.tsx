/** Settings → Server → «Подключить сервер»: the choice between a rented and an own server, then the installer in a dialog. */
import { useCallback, useRef, useState } from "react"
import { ArrowLeft, Cloud, Monitor, X } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import type { InstallerMode } from "../../../shared/server-installer"
import { ServerInstaller, type ServerInstallerProps } from "./server-installer"
import { InstallerHostContext, Screen } from "./screens"

/** The first step when the caller does not know yet (the wizard asks "rent or own" itself and mounts <ServerInstaller mode> directly). */
export function ServerInstallerFlow({ onDone, onCancel, api, registerBack, pace }: Omit<ServerInstallerProps, "mode">) {
  const t = useT()
  const [mode, setMode] = useState<InstallerMode | null>(null)
  if (mode) return <ServerInstaller mode={mode} onDone={onDone} onCancel={() => setMode(null)} registerBack={registerBack} api={api} pace={pace} />
  // The dialog has its own arrow row and closes with ×; the chooser needs no second way out.
  return (
    <InstallerHostContext.Provider value={{ embedded: false, backInHeader: Boolean(registerBack), registerBack }}>
    <Screen title={t("serverInstaller.chooser.title")} lead={t("serverInstaller.chooser.lead")} handlers={{ onBack: registerBack ? undefined : onCancel }}>
      <div className="flex flex-col gap-2">
        {([["rent", Cloud, "serverInstaller.chooser.rent", "serverInstaller.chooser.rentHint"], ["own", Monitor, "serverInstaller.chooser.own", "serverInstaller.chooser.ownHint"]] as const).map(([id, Icon, title, hint]) => (
          <button key={id} type="button" className="flex items-start gap-3 rounded-lg border border-hairline px-3 py-3 text-left hover:bg-muted/40" onClick={() => setMode(id)}>
            <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
            <span className="flex flex-col"><span className="text-body font-medium">{t(title)}</span><span className="text-meta text-muted-foreground">{t(hint)}</span></span>
          </button>
        ))}
      </div>
    </Screen>
    </InstallerHostContext.Provider>
  )
}

export function ServerInstallerDialog({ open, onClose, api }: { open: boolean; onClose: () => void; api?: ServerInstallerProps["api"] }) {
  const t = useT()
  // The screen inside hands its «one screen back» up: the arrow sits on the × row, the title starts below.
  const backRef = useRef<(() => void) | null>(null)
  const [hasBack, setHasBack] = useState(false)
  const registerBack = useCallback((handler: (() => void) | null) => { backRef.current = handler; setHasBack(handler !== null) }, [])
  if (!open) return null
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/60 p-5">
      <section role="dialog" aria-modal="true" aria-label={t("serverInstaller.chooser.title")} className="max-h-[90vh] w-full max-w-xl overflow-auto rounded-xl border border-hairline bg-background p-6 text-foreground shadow-float select-text">
        <div className="mb-3 flex h-7 items-center justify-between">
          {hasBack ? (
            <button type="button" className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground" aria-label={t("serverInstaller.common.back")} onClick={() => backRef.current?.()}><ArrowLeft className="h-4 w-4" /></button>
          ) : <span />}
          <Button type="button" variant="ghost" size="sm" className="h-7 w-7 px-0" aria-label={t("serverInstaller.common.close")} onClick={onClose}><X className="h-4 w-4" /></Button>
        </div>
        <ServerInstallerFlow onCancel={onClose} onDone={onClose} registerBack={registerBack} api={api} />
      </section>
    </div>
  )
}
